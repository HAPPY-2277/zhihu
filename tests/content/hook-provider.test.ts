import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Paragraph } from '../../src/shared/types';
import { isAnchored } from '../../src/shared/deterministic';
import { validateHook } from '../../src/shared/schema';
import { OUTBOUND_KEYS, outboundKeysOf } from '../../src/shared/outbound';
import { MSG_HOOK_REQUEST } from '../../src/shared/messages';
import { createMockProvider, createProxyProvider, HookProviderError, restInTenths } from '../../src/content/hook-provider';

const CONTENT_ID = '0123456789abcdef';
const SESSION_ID = '11111111-2222-4333-8444-555555555555';

function paragraphs(): Paragraph[] {
  return Array.from({ length: 8 }, (_, index) => {
    const text = `第${index + 1}段：这段正文用来验证 provider 产出的锚定引文确实是原文子串，不是模型编的。`;
    return { idx: index, text, chars: text.length, top: index * 100 };
  });
}

const input = {
  contentId: CONTENT_ID,
  bucket: 3,
  progress: 0.34,
  title: '一篇长文',
  window: paragraphs().slice(2, 6).map((paragraph) => paragraph.text),
  windowStart: 2,
};

describe('mock provider', () => {
  it('三条候选都能过 Schema，且锚定在后文段落上', async () => {
    const provider = createMockProvider();
    const tension = await provider.extractTension(input);
    const raw = await provider.generateHooks({ ...input, tension });

    expect(raw).toHaveLength(3);
    for (const item of raw) {
      const checked = validateHook(item);
      expect(checked.ok).toBe(true);
      if (checked.ok) expect(isAnchored(checked.hook.anchor, paragraphs())).toBe(true);
    }
  });

  it('文案随剩余份数变化：同一策略在 30% 与 80% 不同', async () => {
    const provider = createMockProvider();
    const low = await provider.generateHooks({ ...input, progress: 0.3, tension: await provider.extractTension(input) });
    const high = await provider.generateHooks({ ...input, progress: 0.8, tension: await provider.extractTension(input) });
    expect(JSON.stringify(low)).not.toBe(JSON.stringify(high));
    expect(restInTenths(0.3)).toBe('七成');
  });

  it('rewrite 是身份函数：mock 不改写，保证同输入同产出（含 title 透传）', async () => {
    const provider = createMockProvider();
    const tension = await provider.extractTension(input);
    const raw = await provider.generateHooks({ ...input, tension });
    const checked = raw.map((item) => validateHook(item)).flatMap((result) => (result.ok ? [result.hook] : []));
    const withTitle = checked.map((hook) => ({ ...hook, title: '后头有转折' }));
    const rewritten = await provider.rewrite(withTitle, input);
    expect(rewritten.map((item) => item.text)).toEqual(checked.map((hook) => hook.text));
    expect(rewritten.every((item) => item.title === '后头有转折')).toBe(true);
  });

  it('窗口里没有数字也没有问句时，张力点为空但不报错', async () => {
    const provider = createMockProvider();
    const quiet = { ...input, window: ['这一段只有平铺直叙的叙述，没有数字也没有问号'] };
    const tension = await provider.extractTension(quiet);
    expect(tension.evidence).toEqual([]);
    expect(tension.counterintuitive).toEqual([]);
    expect(tension.controversies).toEqual([]);
  });

  it('窗口段落为空串时跳过该条候选，不产出半条脏数据', async () => {
    const provider = createMockProvider();
    const tension = await provider.extractTension(input);
    const raw = await provider.generateHooks({ ...input, window: ['', '', ''], tension });
    expect(raw).toEqual([]);
  });
});

describe('proxy provider', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('额度失败抛 quota，普通失败抛 http：UI 要能区分「换条路」和「重试」（T5-1）', async () => {
    vi.stubGlobal('chrome', {
      runtime: { sendMessage: vi.fn(async () => ({ ok: false, reason: 'quota' })) },
    });
    const provider = createProxyProvider({ endpoint: 'https://proxy.example.com', sessionId: SESSION_ID });
    const error = await provider.extractTension(input).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HookProviderError);
    expect((error as HookProviderError).failure).toBe('quota');

    vi.stubGlobal('chrome', {
      runtime: { sendMessage: vi.fn(async () => ({ ok: false, reason: 'timeout' })) },
    });
    const second = await provider.extractTension(input).catch((e: unknown) => e);
    expect((second as HookProviderError).failure).toBe('timeout');

    vi.stubGlobal('chrome', {
      runtime: { sendMessage: vi.fn(async () => ({ ok: false, reason: 'network' })) },
    });
    const third = await provider.extractTension(input).catch((e: unknown) => e);
    expect((third as HookProviderError).failure).toBe('network');
  });

  it('服务端信封 ok:false 时把 reason 透传成 failure；信封不是对象记 unknown', async () => {
    vi.stubGlobal('chrome', {
      runtime: { sendMessage: vi.fn(async () => ({ ok: true, data: { ok: false, reason: 'quota' } })) },
    });
    const provider = createProxyProvider({ endpoint: 'https://proxy.example.com', sessionId: SESSION_ID });
    const quota = await provider.extractTension(input).catch((e: unknown) => e);
    expect((quota as HookProviderError).failure).toBe('quota');

    vi.stubGlobal('chrome', {
      runtime: { sendMessage: vi.fn(async () => ({ ok: true, data: 'not-an-object' })) },
    });
    const unknown = await provider.extractTension(input).catch((e: unknown) => e);
    expect((unknown as HookProviderError).failure).toBe('unknown');
  });

  it('background 完全无响应时也给出可判定的失败类型，而不是 TypeError', async () => {
    vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn(async () => undefined) } });
    const provider = createProxyProvider({ endpoint: 'https://proxy.example.com', sessionId: SESSION_ID });
    const error = await provider.extractTension(input).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HookProviderError);
    expect((error as HookProviderError).failure).toBe('unknown');
  });

  it('额度失败抛 quota，普通失败抛 http：UI 要能区分「换条路」和「重试」（T5-1）', async () => {
    vi.stubGlobal('chrome', {
      runtime: { sendMessage: vi.fn(async () => ({ ok: false, reason: 'quota' })) },
    });
    const provider = createProxyProvider({ endpoint: 'https://proxy.example.com', sessionId: SESSION_ID });
    const error = await provider.extractTension(input).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HookProviderError);
    expect((error as HookProviderError).failure).toBe('quota');

    vi.stubGlobal('chrome', {
      runtime: { sendMessage: vi.fn(async () => ({ ok: false, reason: 'timeout' })) },
    });
    const second = await provider.extractTension(input).catch((e: unknown) => e);
    expect((second as HookProviderError).failure).toBe('timeout');

    vi.stubGlobal('chrome', {
      runtime: { sendMessage: vi.fn(async () => ({ ok: false, reason: 'network' })) },
    });
    const third = await provider.extractTension(input).catch((e: unknown) => e);
    expect((third as HookProviderError).failure).toBe('network');
  });

  it('服务端信封 ok:false 时把 reason 透传成 failure；信封不是对象记 unknown', async () => {
    vi.stubGlobal('chrome', {
      runtime: { sendMessage: vi.fn(async () => ({ ok: true, data: { ok: false, reason: 'quota' } })) },
    });
    const provider = createProxyProvider({ endpoint: 'https://proxy.example.com', sessionId: SESSION_ID });
    const quota = await provider.extractTension(input).catch((e: unknown) => e);
    expect((quota as HookProviderError).failure).toBe('quota');

    vi.stubGlobal('chrome', {
      runtime: { sendMessage: vi.fn(async () => ({ ok: true, data: 'not-an-object' })) },
    });
    const unknown = await provider.extractTension(input).catch((e: unknown) => e);
    expect((unknown as HookProviderError).failure).toBe('unknown');
  });

  it('background 完全无响应时也给出可判定的失败类型，而不是 TypeError', async () => {
    vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn(async () => undefined) } });
    const provider = createProxyProvider({ endpoint: 'https://proxy.example.com', sessionId: SESSION_ID });
    const error = await provider.extractTension(input).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HookProviderError);
    expect((error as HookProviderError).failure).toBe('unknown');
  });

  it('只把 §0.7 的四字段载荷发给 background，张力点与进度不上送', async () => {
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(async (message: Record<string, unknown>) => {
          sent.push(message);
          // background 原样转发服务端信封；这里模拟真实的二层结构
          return { ok: true, data: { ok: true, data: [], model: 'drill-model-v1', promptVersion: 'hook-p1' } };
        }),
      },
    });

    const provider = createProxyProvider({ endpoint: 'https://proxy.example.com', sessionId: SESSION_ID });
    const tension = await provider.extractTension(input);
    await provider.generateHooks({ ...input, tension });

    expect(sent).toHaveLength(2);
    expect(sent.map((message) => message.action)).toEqual(['tension', 'oneshot']);
    for (const message of sent) {
      expect(message.type).toBe(MSG_HOOK_REQUEST);
      expect(message.endpoint).toBe('https://proxy.example.com');
      expect(outboundKeysOf(message.payload)).toEqual([...OUTBOUND_KEYS].sort());
      const payload = message.payload as Record<string, unknown>;
      expect(payload.sessionId).toBe(SESSION_ID);
      expect(payload.contentId).toBe(CONTENT_ID);
      // 张力点、进度桶、窗口下标的键名一律不出现
      expect(Object.keys(payload)).not.toContain('tension');
      expect(Object.keys(payload)).not.toContain('bucket');
    }
  });

  it('信封里没有 data 时按空结果处理，交给 Schema 步重试/降级', async () => {
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(async () => ({ ok: true, data: { ok: true, model: 'm', promptVersion: 'p' } })),
      },
    });
    const provider = createProxyProvider({ endpoint: 'https://proxy.example.com', sessionId: SESSION_ID });
    const tension = await provider.extractTension(input);
    await expect(provider.generateHooks({ ...input, tension })).resolves.toEqual([]);
    await expect(provider.rewrite([], input)).resolves.toEqual([]);
  });

  it('服务端草稿在本地补成可过 Schema 的 Hook，锚点是窗口原文子串', async () => {
    const drafts = [
      { strategy: 'suspense', text: '后头那段把前头的话拧了个弯。', paragraph: 2 },
      { strategy: 'unknown', text: '策略不在枚举里', paragraph: 1 },
      { strategy: 'unfinished', text: '段落号越界', paragraph: 99 },
    ];
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(async () => ({
          ok: true,
          data: {
            ok: true,
            data: { hooks: drafts },
            model: 'drill-model-v1',
            promptVersion: 'hook-p1',
          },
        })),
      },
    });
    const provider = createProxyProvider({ endpoint: 'https://proxy.example.com', sessionId: SESSION_ID });
    const tension = await provider.extractTension(input);
    const hooks = await provider.generateHooks({ ...input, tension });
    expect(hooks).toHaveLength(1);
    const checked = validateHook(hooks[0]);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const hook = checked.hook;
    expect(hook.source).toBe('llm');
    expect(hook.model).toBe('drill-model-v1');
    expect(hook.promptVersion).toBe('hook-p1');
    expect(hook.anchor.paragraphIdx).toBe(3);
    expect(isAnchored(hook.anchor, paragraphs())).toBe(true);
    expect(Object.keys(hooks[0] as Record<string, unknown>)).not.toContain('paragraph');
  });

  it('载荷不合法（contentId 非 16 hex）时直接抛错，不绕过白名单补发', async () => {
    const provider = createProxyProvider({ endpoint: 'https://proxy.example.com', sessionId: SESSION_ID });
    await expect(provider.extractTension({ ...input, contentId: 'not-a-hash' })).rejects.toThrow('出站载荷不合法');
  });

  it('background 报错时抛出，交给流水线降级', async () => {
    vi.stubGlobal('chrome', {
      runtime: { sendMessage: vi.fn(async () => ({ ok: false, reason: 'http' })) },
    });
    const provider = createProxyProvider({ endpoint: 'https://proxy.example.com', sessionId: SESSION_ID });
    await expect(provider.extractTension(input)).rejects.toThrow('代理tension失败');
  });
});

describe('剩余份数的边界', () => {
  it('读到底说一成，一点没读说十成', async () => {
    expect(restInTenths(0)).toBe('十成');
    expect(restInTenths(1)).toBe('一成');
  });
});
