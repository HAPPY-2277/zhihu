import { describe, expect, it, vi } from 'vitest';
import { OUTBOUND_KEYS } from '../../src/shared/outbound';
import { forwardHook, hookEndpointOf, isAllowedEndpoint, PROXY_TIMEOUT_MS, reasonOfStatus, type ProxyLogLine } from '../../src/background/proxy';

const payload = {
  contentId: '0123456789abcdef',
  title: '一篇长文',
  sessionId: '11111111-2222-4333-8444-555555555555',
  paragraphs: ['未读窗口第一段正文', '未读窗口第二段正文'],
};

interface Captured {
  url: string;
  init: RequestInit;
  body: { action: string; payload: Record<string, unknown> };
}

function fakeFetch(handler: (captured: Captured) => Response | Promise<Response>) {
  const captured: Captured[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Captured['body'];
    const item: Captured = { url: String(url), init: init ?? {}, body };
    captured.push(item);
    return handler(item);
  }) as unknown as typeof fetch;
  return { fetchImpl, captured };
}

describe('endpoint 校验', () => {
  it('只允许 https', () => {
    expect(isAllowedEndpoint('https://proxy.example.com')).toBe(true);
    expect(isAllowedEndpoint('http://proxy.example.com')).toBe(false);
    expect(isAllowedEndpoint('not-a-url')).toBe(false);
  });

  it('拼成单一 /hook 端点，去掉尾部斜杠', () => {
    expect(hookEndpointOf('https://proxy.example.com/')).toBe('https://proxy.example.com/hook');
    expect(hookEndpointOf('https://proxy.example.com/v1')).toBe('https://proxy.example.com/v1/hook');
  });
});

describe('forwardHook', () => {
  it('POST 到 /hook，请求体只有 action + 四字段载荷', async () => {
    const { fetchImpl, captured } = fakeFetch(() => new Response(JSON.stringify({ hooks: [], tokens: 42 }), { status: 200 }));
    const result = await forwardHook({ endpoint: 'https://proxy.example.com', action: 'generate', payload, fetchImpl });

    expect(result).toEqual({ ok: true, data: { hooks: [], tokens: 42 } });
    expect(captured).toHaveLength(1);
    const [call] = captured;
    expect(call?.url).toBe('https://proxy.example.com/hook');
    expect(call?.init.method).toBe('POST');
    expect(call?.body.action).toBe('generate');
    expect(Object.keys(call?.body.payload ?? {}).sort()).toEqual([...OUTBOUND_KEYS].sort());
  });

  it('日志只记 requestId/动作/耗时/状态码/ token 数，不含正文', async () => {
    const lines: ProxyLogLine[] = [];
    const { fetchImpl } = fakeFetch(() => new Response(JSON.stringify({ tokens: 7 }), { status: 200 }));
    await forwardHook({
      endpoint: 'https://proxy.example.com',
      action: 'tension',
      payload,
      fetchImpl,
      log: (line) => lines.push(line),
    });

    const [line] = lines;
    expect(line).toBeDefined();
    expect(Object.keys(line ?? {}).sort()).toEqual(['action', 'ms', 'requestId', 'status', 'tokens']);
    expect(JSON.stringify(line)).not.toContain('未读窗口');
  });

  it('非 2xx 返回 http，不当成成功', async () => {
    const lines: ProxyLogLine[] = [];
    const { fetchImpl } = fakeFetch(() => new Response('bad', { status: 503 }));
    const result = await forwardHook({
      endpoint: 'https://proxy.example.com',
      action: 'generate',
      payload,
      fetchImpl,
      log: (line) => lines.push(line),
    });
    expect(result).toEqual({ ok: false, reason: 'http' });
    expect(lines[0]?.status).toBe(503);
  });

  it('超时判定为 timeout（区别于网络错误）', async () => {
    const fetchImpl = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      })) as unknown as typeof fetch;

    const result = await forwardHook({
      endpoint: 'https://proxy.example.com',
      action: 'generate',
      payload,
      fetchImpl,
      timeoutMs: 10,
    });
    expect(result).toEqual({ ok: false, reason: 'timeout' });
  });

  it('端点不合法时直接拒绝，不发请求', async () => {
    const fetchSpy = vi.fn();
    const result = await forwardHook({
      endpoint: 'http://insecure.example.com',
      action: 'generate',
      payload,
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(result).toEqual({ ok: false, reason: 'bad-endpoint' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('默认超时与整条链预算同量级', () => {
    expect(PROXY_TIMEOUT_MS).toBe(2500);
  });
});

describe('reasonOfStatus（T5-1 额度与普通失败要分开）', () => {
  it('429 / 403 记额度，其余 4xx/5xx 记 http', () => {
    expect(reasonOfStatus(429)).toBe('quota');
    expect(reasonOfStatus(403)).toBe('quota');
    expect(reasonOfStatus(500)).toBe('http');
    expect(reasonOfStatus(401)).toBe('http');
  });
});
