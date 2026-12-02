import { describe, expect, it, vi } from 'vitest';
import { createHookHandler, sanitizeDrafts, type ServerLogLine } from '../../server/handler';

const CONTENT_ID = '0123456789abcdef';
const SESSION_ID = '11111111-2222-4333-8444-555555555555';

const PAYLOAD = {
  contentId: CONTENT_ID,
  title: '一篇长文',
  sessionId: SESSION_ID,
  paragraphs: ['第一段讲了个开头。', '第二段把话头拧了一下。', '第三段留了个问题。'],
};

const ENV = { LLM_API_KEY: 'test-key', LLM_MODEL: 'drill-model-v1', LLM_BASE_URL: 'https://llm.example.com' };

function request(action: string, payload: unknown = PAYLOAD, init: RequestInit = {}): Request {
  return new Request('https://proxy.example.com/hook', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, payload }),
    ...init,
  });
}

function llmFetch(content: string, tokens = 42): typeof fetch {
  return vi.fn(async () =>
    new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { total_tokens: tokens } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  ) as unknown as typeof fetch;
}

function makeHandler(overrides: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch } = {}) {
  const lines: ServerLogLine[] = [];
  const handler = createHookHandler({
    env: overrides.env ?? ENV,
    fetchImpl: overrides.fetchImpl ?? llmFetch('{}'),
    now: () => 1000,
    log: (line) => lines.push(line),
  });
  return { handler, lines };
}

describe('代理端点的基础行为', () => {
  it('OPTIONS 预检返回 204 且带 CORS 头', async () => {
    const { handler } = makeHandler();
    const response = await handler(
      new Request('https://proxy.example.com/hook', { method: 'OPTIONS' }),
    );
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('access-control-allow-methods')).toContain('POST');
  });

  it('非 /hook 路径 404，非 POST 方法 405', async () => {
    const { handler } = makeHandler();
    expect((await handler(new Request('https://proxy.example.com/other'))).status).toBe(404);
    expect((await handler(new Request('https://proxy.example.com/hook'))).status).toBe(405);
  });

  it('顶层夹带多余字段、payload 缺字段、action 非法都按 400 拒绝', async () => {
    const { handler } = makeHandler();
    const extra = new Request('https://proxy.example.com/hook', {
      method: 'POST',
      body: JSON.stringify({ action: 'generate', payload: PAYLOAD, extra: '夹带' }),
    });
    const rejected = await handler(extra);
    expect(rejected.status).toBe(400);
    expect(((await rejected.json()) as { ok: boolean }).ok).toBe(false);

    const missing = await handler(request('generate', { ...PAYLOAD, paragraphs: [] }));
    expect(missing.status).toBe(400);

    const badAction = await handler(request('summarize'));
    expect(badAction.status).toBe(400);
  });

  it('缺密钥/模型 id 时 500，不把配置细节回给客户端', async () => {
    const { handler, lines } = makeHandler({ env: { LLM_MODEL: 'drill-model-v1' } });
    const response = await handler(request('generate'));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, error: 'server-config' });
    expect(lines).toHaveLength(1);
    expect(lines[0]?.error).toBe('config');
  });
});

describe('调用模型的硬参数与响应整形', () => {
  it('temperature=0、模型 id 钉版本、json_object，且请求体不含 sessionId', async () => {
    const fetchImpl = llmFetch(
      JSON.stringify({ hooks: [{ strategy: 'suspense', text: '还剩七成没看，后头有个转折。', paragraph: 2 }] }),
    );
    const { handler } = makeHandler({ fetchImpl });
    const response = await handler(request('generate'));
    expect(response.status).toBe(200);

    const sent = vi.mocked(fetchImpl).mock.calls[0];
    expect(sent?.[0]).toBe('https://llm.example.com/chat/completions');
    const body = JSON.parse(String(sent?.[1]?.body)) as Record<string, unknown>;
    expect(body.model).toBe('drill-model-v1');
    expect(body.temperature).toBe(0);
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(JSON.stringify(body)).not.toContain(SESSION_ID);
    expect(JSON.stringify(body)).not.toContain(CONTENT_ID);
  });

  it('成功响应带 data/model/promptVersion/tokens，日志不含正文', async () => {
    const fetchImpl = llmFetch(
      JSON.stringify({ hooks: [{ strategy: 'suspense', text: '还剩七成没看，后头有个转折。', paragraph: 2 }] }),
      42,
    );
    const { handler, lines } = makeHandler({ fetchImpl });
    const response = await handler(request('generate'));
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.model).toBe('drill-model-v1');
    expect(body.promptVersion).toBe('hook-p1');
    expect(body.tokens).toBe(42);
    expect(body.data).toEqual([{ strategy: 'suspense', text: '还剩七成没看，后头有个转折。', paragraph: 2 }]);

    const logged = JSON.stringify(lines);
    expect(logged).not.toContain('还剩七成');
    expect(logged).not.toContain('第一段');
    expect(lines[0]?.status).toBe(200);
    expect(lines[0]?.action).toBe('generate');
  });

  it('模型回不是 JSON 时 502 bad-json', async () => {
    const { handler } = makeHandler({ fetchImpl: llmFetch('这不是 JSON') });
    const response = await handler(request('generate'));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ ok: false, error: 'bad-json' });
  });

  it('草稿全被整形规则丢弃时 502 empty-output', async () => {
    const fetchImpl = llmFetch(
      JSON.stringify({ hooks: [{ strategy: 'unknown', text: '策略不在枚举里', paragraph: 1 }] }),
    );
    const { handler } = makeHandler({ fetchImpl });
    const response = await handler(request('generate'));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ ok: false, error: 'empty-output' });
  });

  it('上游非 2xx 映射为 502 upstream，超时映射为 504 timeout', async () => {
    const upstream: typeof fetch = vi.fn(async () => new Response('denied', { status: 401 })) as unknown as typeof fetch;
    const { handler } = makeHandler({ fetchImpl: upstream });
    const failed = await handler(request('tension'));
    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({ ok: false, error: 'upstream' });

    const hanging: typeof fetch = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    ) as unknown as typeof fetch;
    const { handler: slow } = makeHandler({ env: { ...ENV, LLM_TIMEOUT_MS: '5' }, fetchImpl: hanging });
    const timedOut = await slow(request('tension'));
    expect(timedOut.status).toBe(504);
    expect(await timedOut.json()).toEqual({ ok: false, error: 'timeout' });
  });

  it('张力点按五类字段整形，非字符串与超长条目被丢弃', async () => {
    const fetchImpl = llmFetch(
      JSON.stringify({
        tension: { turns: ['反转', 3, 'x'.repeat(200)], conclusions: [], counterintuitive: [], evidence: [], controversies: [] },
      }),
    );
    const { handler } = makeHandler({ fetchImpl });
    const body = (await (await handler(request('tension'))).json()) as { data: unknown };
    expect(body.data).toEqual({ turns: ['反转'], conclusions: [], counterintuitive: [], evidence: [], controversies: [] });
  });

  it('oneshot 只调一次上游，同时返回张力点与草稿', async () => {
    const fetchImpl = llmFetch(
      JSON.stringify({ hooks: [{ strategy: 'suspense', text: '后头那句把前头拧了个弯。', paragraph: 2 }] }),
    );
    const { handler, lines } = makeHandler({ fetchImpl });
    const response = await handler(request('oneshot'));
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { hooks: Array<{ strategy: string; text: string; paragraph: number }> };
      model: string;
    };
    expect(body.data.hooks).toEqual([{ strategy: 'suspense', text: '后头那句把前头拧了个弯。', paragraph: 2 }]);
    expect(body.model).toBe('drill-model-v1');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(lines[0]?.action).toBe('oneshot');
  });

  it('oneshot 草稿全空时 502 empty-output，不返回半条结果', async () => {
    const fetchImpl = llmFetch(
      JSON.stringify({ hooks: [{ strategy: 'unknown', text: 'x', paragraph: 1 }] }),
    );
    const { handler } = makeHandler({ fetchImpl });
    const response = await handler(request('oneshot'));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ ok: false, error: 'empty-output' });
  });
});

describe('sanitizeDrafts', () => {
  it('最多三条，丢弃超长文本、越界段落号与非法策略', () => {
    const drafts = [
      { strategy: 'suspense', text: 'a'.repeat(81), paragraph: 1 },
      { strategy: 'suspense', text: '正常一条', paragraph: 1 },
      { strategy: 'counterintuitive', text: '正常两条', paragraph: 2 },
      { strategy: 'unfinished', text: '正常三条', paragraph: 3 },
      { strategy: 'unfinished', text: '第四条应被截断', paragraph: 3 },
      { strategy: 'unfinished', text: '段落号越界', paragraph: 9 },
    ];
    expect(sanitizeDrafts(drafts, 3)).toEqual([
      { strategy: 'suspense', text: '正常一条', paragraph: 1 },
      { strategy: 'counterintuitive', text: '正常两条', paragraph: 2 },
      { strategy: 'unfinished', text: '正常三条', paragraph: 3 },
    ]);
    expect(sanitizeDrafts('not-array', 3)).toEqual([]);
  });
});
