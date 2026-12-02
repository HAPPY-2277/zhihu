import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Paragraph } from '../../src/shared/types';
import { isAnchored } from '../../src/shared/deterministic';
import { createMockProvider, restInTenths, HookProviderError, type HookProvider } from '../../src/content/hook-provider';
import {
  MAX_HOOKS,
  STEP_BUDGET_MS,
  bucketOf,
  buildFallbackHook,
  buildTemplateHooks,
  createHookPipeline,
  createMemoryHookCache,
  hookCacheKey,
  sliceWindow,
  type HookRunInput,
} from '../../src/content/hook';

const CONTENT_ID = 'a1b2c3d4e5f60718';

function makeParagraphs(count: number): Paragraph[] {
  return Array.from({ length: count }, (_, index) => {
    const text = `这是第${index + 1}段正文，用来验证未读窗口切片与锚定校验在长文里的表现是否稳定可靠，顺便凑够一段的长度。`;
    return { idx: index, text, chars: text.length, top: index * 120 };
  });
}

function runInput(progress: number, paragraphs: Paragraph[] = makeParagraphs(40)): HookRunInput {
  return { contentId: CONTENT_ID, title: '一篇长文', progress, paragraphs };
}

function withCounter(base: HookProvider): { provider: HookProvider; calls: { tension: number; generate: number; rewrite: number } } {
  const calls = { tension: 0, generate: 0, rewrite: 0 };
  return {
    calls,
    provider: {
      ...base,
      extractTension: (input) => {
        calls.tension += 1;
        return base.extractTension(input);
      },
      generateHooks: (input) => {
        calls.generate += 1;
        return base.generateHooks(input);
      },
      rewrite: (hooks, input) => {
        calls.rewrite += 1;
        return base.rewrite(hooks, input);
      },
    },
  };
}

describe('sliceWindow', () => {
  it('取 [p, p+0.35] 覆盖的段落区间', () => {
    const paragraphs = makeParagraphs(40);
    expect(sliceWindow(paragraphs, 0.3)).toEqual({ from: 12, to: 26 });
    expect(sliceWindow(paragraphs, 0.55)).toEqual({ from: 22, to: 36 });
  });

  it('到底时窗口收到最后一段，不会是空窗口', () => {
    expect(sliceWindow(makeParagraphs(40), 1)).toEqual({ from: 39, to: 40 });
  });

  it('空正文返回空区间', () => {
    expect(sliceWindow([], 0.5)).toEqual({ from: 0, to: 0 });
  });
});

describe('进度桶与缓存 key', () => {
  it('floor(p*10)，p=1 为 10', () => {
    expect(bucketOf(0.37)).toBe(3);
    expect(bucketOf(1)).toBe(10);
    expect(bucketOf(-1)).toBe(0);
  });

  it('key = contentId:bucket', () => {
    expect(hookCacheKey(CONTENT_ID, 4)).toBe(`${CONTENT_ID}:4`);
  });
});

describe('内存缓存', () => {
  it('缓存超过 32 条时裁掉最早的，不会无限长', () => {
    const cache = createMemoryHookCache();
    const entry = { bucket: 0, hooks: [], createdAt: 0 };
    for (let index = 0; index < 40; index += 1) cache.set(`k${index}`, entry);
    expect(cache.get('k0')).toBeNull();
    expect(cache.get('k39')).toBe(entry);
  });
});

describe('七步流水线（本地 mock provider）', () => {
  it('同一篇文章三个不同进度产出三条内容不同的钩子（T3-3 完成信号）', async () => {
    const paragraphs = makeParagraphs(40);
    const pipeline = createHookPipeline({ provider: createMockProvider(), cache: createMemoryHookCache() });

    const results = await Promise.all([0.3, 0.55, 0.8].map((progress) => pipeline.run(runInput(progress, paragraphs))));

    const texts = results.map((result) => result.hooks[0]?.text ?? '');
    const anchors = results.map((result) => result.hooks[0]?.anchor.paragraphIdx ?? -1);

    for (const result of results) {
      expect(result.degrade).toBeNull();
      expect(result.hooks).toHaveLength(MAX_HOOKS);
      expect(result.source).toBe('template');
      expect(new Set(result.hooks.map((hook) => hook.strategy)).size).toBe(MAX_HOOKS);
      for (const hook of result.hooks) {
        expect(isAnchored(hook.anchor, paragraphs)).toBe(true);
      }
    }

    expect(new Set(texts).size).toBe(3);
    expect(new Set(anchors).size).toBe(3);
  });

  it('每一步都有独立日志，且日志里不出现正文', async () => {
    const logs: Array<{ step: string; note?: string }> = [];
    const pipeline = createHookPipeline({
      provider: createMockProvider(),
      cache: createMemoryHookCache(),
      log: (entry) => logs.push({ step: entry.step, note: entry.note }),
    });
    await pipeline.run(runInput(0.3));

    const steps = logs.map((entry) => entry.step);
    expect(steps).toEqual(['slice', 'cache', 'tension', 'generate', 'schema', 'gate', 'rewrite']);
    for (const entry of logs) {
      expect(entry.note ?? '').not.toContain('这是第');
    }
  });

  it('单次生成模式跳过独立张力点与改写，只调一次 provider', async () => {
    const base = createMockProvider();
    const calls = { tension: 0, generate: 0, rewrite: 0 };
    const provider: HookProvider = {
      ...base,
      singleShot: true,
      extractTension: (input) => {
        calls.tension += 1;
        return base.extractTension(input);
      },
      generateHooks: (input) => {
        calls.generate += 1;
        return base.generateHooks(input);
      },
      rewrite: (hooks, input) => {
        calls.rewrite += 1;
        return base.rewrite(hooks, input);
      },
    };
    const logs: string[] = [];
    const pipeline = createHookPipeline({
      provider,
      cache: createMemoryHookCache(),
      log: (entry) => logs.push(entry.step),
    });
    const result = await pipeline.run(runInput(0.4));

    expect(calls).toEqual({ tension: 0, generate: 1, rewrite: 0 });
    expect(logs).toEqual(['slice', 'cache', 'generate', 'schema', 'gate']);
    expect(result.degrade).toBeNull();
    expect(result.hooks).toHaveLength(MAX_HOOKS);
  });

  it('单次生成模式的超时预算放宽到 3.8s，不会在 2.5s 处提前放弃', async () => {
    vi.useFakeTimers();
    try {
      const base = createMockProvider();
      const provider: HookProvider = { ...base, singleShot: true, generateHooks: () => new Promise(() => {}) };
      const pipeline = createHookPipeline({ provider, cache: createMemoryHookCache() });

      let settled = false;
      const pending = pipeline.run(runInput(0.4)).then((value) => {
        settled = true;
        return value;
      });
      await vi.advanceTimersByTimeAsync(2600);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(1400);
      const result = await pending;
      expect(result.degrade).toBe('timeout');
      expect(result.hooks.length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('改写失败回退原稿：润色不该拖垮整条链', async () => {
    const base = createMockProvider();
    const provider: HookProvider = {
      ...base,
      rewrite: async () => {
        throw new Error('rewrite-boom');
      },
    };
    const pipeline = createHookPipeline({ provider, cache: createMemoryHookCache() });
    const result = await pipeline.run(runInput(0.4));

    expect(result.degrade).toBeNull();
    expect(result.hooks).toHaveLength(MAX_HOOKS);
    expect(result.hooks[0]?.source).toBe('template');
  });

  it('缓存命中直接返回：不再调用 provider，标记 cached', async () => {    const { provider, calls } = withCounter(createMockProvider());
    const pipeline = createHookPipeline({ provider, cache: createMemoryHookCache() });

    const first = await pipeline.run(runInput(0.3));
    const second = await pipeline.run(runInput(0.3));

    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.hooks[0]?.text).toBe(first.hooks[0]?.text);
    expect(calls.generate).toBe(1);
  });

  it('缓存命中在 200ms 内返回，且不发第二次生成（3-6 完成信号）', async () => {
    const base = createMockProvider();
    let generateCalls = 0;
    const provider: HookProvider = {
      ...base,
      generateHooks: async (input) => {
        generateCalls += 1;
        // 模拟真实模型延迟：首次必须等，命中缓存后不允许再等
        await new Promise((resolve) => setTimeout(resolve, 30));
        return base.generateHooks(input);
      },
    };
    const pipeline = createHookPipeline({ provider, cache: createMemoryHookCache() });
    await pipeline.run(runInput(0.42));

    const startedAt = performance.now();
    const hit = await pipeline.run(runInput(0.42));
    const elapsed = performance.now() - startedAt;

    expect(hit.cached).toBe(true);
    expect(generateCalls).toBe(1);
    expect(elapsed).toBeLessThan(200);
  });

  it('同输入跑两次文案一致（3-6 的离线前置）', async () => {
    const pipelineA = createHookPipeline({ provider: createMockProvider(), cache: createMemoryHookCache() });
    const pipelineB = createHookPipeline({ provider: createMockProvider(), cache: createMemoryHookCache() });
    const a = await pipelineA.run(runInput(0.55));
    const b = await pipelineB.run(runInput(0.55));
    expect(a.hooks.map((hook) => hook.text)).toEqual(b.hooks.map((hook) => hook.text));
  });

  it('空正文：不出钩子，也不编（degrade=no-window）', async () => {
    const pipeline = createHookPipeline({ provider: createMockProvider(), cache: createMemoryHookCache() });
    const result = await pipeline.run(runInput(0.3, []));
    expect(result.hooks).toEqual([]);
    expect(result.degrade).toBe('no-window');
  });
});

describe('降级链（E09 / 3-8）', () => {
  it('provider 直接抛错 → 模板兜底，仍有三条可展示的钩子', async () => {
    const base = createMockProvider();
    const provider: HookProvider = {
      ...base,
      generateHooks: async () => {
        throw new Error('boom');
      },
    };
    const pipeline = createHookPipeline({ provider, cache: createMemoryHookCache() });
    const result = await pipeline.run(runInput(0.4));

    expect(result.degrade).toBe('provider-error');
    expect(result.hooks).toHaveLength(MAX_HOOKS);
    expect(result.source).toBe('template');
    expect(result.hooks.every((hook) => hook.source === 'template')).toBe(true);
  });

  it('额度耗尽 → 降级理由记 quota，与普通 provider 失败区分（T5-1）', async () => {
    const base = createMockProvider();
    const provider: HookProvider = {
      ...base,
      generateHooks: async () => {
        throw new HookProviderError('quota');
      },
    };
    const pipeline = createHookPipeline({ provider, cache: createMemoryHookCache() });
    const result = await pipeline.run(runInput(0.4));

    expect(result.degrade).toBe('quota');
    // 仍然必须给出可展示的兜底文案，额度问题不等于这一屏没有内容
    expect(result.hooks.length).toBeGreaterThan(0);
  });

  it('模型一直不返回 → 生成步超时降级，不会把页面吊死', async () => {    vi.useFakeTimers();
    try {
      const base = createMockProvider();
      const provider: HookProvider = { ...base, generateHooks: () => new Promise(() => {}) };
      const pipeline = createHookPipeline({ provider, cache: createMemoryHookCache() });

      const pending = pipeline.run(runInput(0.4));
      await vi.advanceTimersByTimeAsync(STEP_BUDGET_MS.generate + 50);
      const result = await pending;

      expect(result.degrade).toBe('timeout');
      expect(result.hooks.length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('Schema 连续不合法 → 重试一次后降级，不静默失败', async () => {
    const base = createMockProvider();
    const calls = { count: 0 };
    const provider: HookProvider = {
      ...base,
      generateHooks: async () => {
        calls.count += 1;
        return [{ strategy: 'suspense' }];
      },
    };
    const pipeline = createHookPipeline({ provider, cache: createMemoryHookCache() });
    const result = await pipeline.run(runInput(0.4));

    expect(calls.count).toBe(2);
    expect(result.degrade).toBe('schema');
    expect(result.hooks.length).toBeGreaterThan(0);
  });

  it('钩子说破后文数字 → 门禁判剧透，落到模板', async () => {
    const paragraphs = makeParagraphs(12);
    paragraphs[0] = {
      ...paragraphs[0]!,
      text: '这个行业在1987年崩过一次，后来花了十年才缓过来，这段历史很少有人提。',
    };
    paragraphs[0].chars = paragraphs[0].text.length;

    const draft = (strategy: 'suspense' | 'counterintuitive' | 'unfinished', text: string) => ({
      schemaVersion: '0.1',
      contentId: CONTENT_ID,
      progressBucket: 0,
      strategy,
      text,
      anchor: { paragraphIdx: 0, quote: '这个行业在1987年崩过一次' },
      source: 'template',
      createdAt: 0,
    });

    const base = createMockProvider();
    const provider: HookProvider = {
      ...base,
      generateHooks: async () => [
        draft('suspense', '1987年那次崩盘，后面还有后续没讲完。'),
        draft('counterintuitive', '1987年那事儿，跟你想的完全不一样。'),
        draft('unfinished', '1987年之后发生了什么，作者没说完。'),
      ],
    };

    const pipeline = createHookPipeline({ provider, cache: createMemoryHookCache() });
    const result = await pipeline.run(runInput(0, paragraphs));

    expect(result.degrade).toBe('gate');
    expect(result.hooks.every((hook) => !hook.text.includes('1987'))).toBe(true);
    expect(result.hooks.length).toBeGreaterThan(0);
  });
});

describe('降级构件', () => {
  it('模板三条各一策略，且都锚定在窗口段落上', () => {
    const paragraphs = makeParagraphs(20);
    const window = paragraphs.slice(6, 13);
    const hooks = buildTemplateHooks({
      contentId: CONTENT_ID,
      bucket: 3,
      progress: 0.3,
      window,
      tension: null,
      now: 1,
    });
    expect(hooks.map((hook) => hook.strategy)).toEqual(['suspense', 'counterintuitive', 'unfinished']);
    for (const hook of hooks) expect(isAnchored(hook.anchor, paragraphs)).toBe(true);
  });

  it('保底真诚版：一条，source=fallback，锚定最长段落', () => {
    const paragraphs = makeParagraphs(20);
    const window = paragraphs.slice(6, 13);
    const [hook] = buildFallbackHook({ contentId: CONTENT_ID, bucket: 3, window, now: 1 });
    expect(hook).toBeDefined();
    expect(hook?.source).toBe('fallback');
    expect(hook && isAnchored(hook.anchor, paragraphs)).toBe(true);
    expect(Array.from(hook?.text ?? '')).toHaveLength(15);
  });

  it('剩余份数按「成」说话', () => {
    expect(restInTenths(0.3)).toBe('七成');
    expect(restInTenths(0.55)).toBe('五成');
    expect(restInTenths(0.8)).toBe('两成');
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});
