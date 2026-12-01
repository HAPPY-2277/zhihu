import { describe, expect, it } from 'vitest';
import { forwardNeighbors, sanitizeNeighborItems } from '../../src/background/neighbors';

const ITEM = {
  title: '一条真实结果',
  url: 'https://zhuanlan.zhihu.com/p/123',
  excerpt: '摘要',
  votes: 12,
  comments: 3,
  author: '某人',
};

describe('sanitizeNeighborItems', () => {
  it('只收字段齐全且是知乎 https 链接的条目', () => {
    const items = sanitizeNeighborItems([
      ITEM,
      { ...ITEM, url: 'https://evil.example.com/p/1' },
      { ...ITEM, url: 'http://zhuanlan.zhihu.com/p/1' },
      { ...ITEM, title: '   ' },
      null,
      'x',
    ]);
    expect(items).toEqual([ITEM]);
  });

  it('非数组输入返回空数组', () => {
    expect(sanitizeNeighborItems(undefined)).toEqual([]);
    expect(sanitizeNeighborItems({ items: [ITEM] })).toEqual([]);
  });
});

describe('forwardNeighbors', () => {
  it('拒绝非 https 端点，不发请求', async () => {
    let called = false;
    const result = await forwardNeighbors({
      endpoint: 'http://localhost:8787',
      query: '标题',
      fetchImpl: async () => {
        called = true;
        return new Response('{}');
      },
    });
    expect(result).toEqual({ ok: false, reason: 'bad-endpoint' });
    expect(called).toBe(false);
  });

  it('命中服务端信封，拼对 query/count 参数', async () => {
    let requested = '';
    const result = await forwardNeighbors({
      endpoint: 'https://proxy.example.com/',
      query: '大模型推理成本',
      count: 3,
      fetchImpl: async (input) => {
        requested = String(input);
        return new Response(JSON.stringify({ ok: true, data: { items: [ITEM] } }), { status: 200 });
      },
    });
    expect(result).toEqual({ ok: true, items: [ITEM] });
    const url = new URL(requested);
    expect(url.pathname).toBe('/neighbors');
    expect(url.searchParams.get('q')).toBe('大模型推理成本');
    expect(url.searchParams.get('count')).toBe('3');
  });

  it('空结果 / HTTP 错误 / 网络异常都返回结构化降级原因', async () => {
    const empty = await forwardNeighbors({
      endpoint: 'https://proxy.example.com',
      query: 'x',
      fetchImpl: async () => new Response(JSON.stringify({ ok: true, data: { items: [] } })),
    });
    expect(empty).toEqual({ ok: false, reason: 'empty' });

    const http = await forwardNeighbors({
      endpoint: 'https://proxy.example.com',
      query: 'x',
      fetchImpl: async () => new Response('{}', { status: 503 }),
    });
    expect(http).toEqual({ ok: false, reason: 'http' });

    const network = await forwardNeighbors({
      endpoint: 'https://proxy.example.com',
      query: 'x',
      fetchImpl: async () => {
        throw new Error('offline');
      },
    });
    expect(network).toEqual({ ok: false, reason: 'network' });
  });

  it('超时按 timeout 归类，不拖住 dashboard', async () => {
    const result = await forwardNeighbors({
      endpoint: 'https://proxy.example.com',
      query: 'x',
      timeoutMs: 20,
      fetchImpl: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    });
    expect(result).toEqual({ ok: false, reason: 'timeout' });
  });

  it('空 query 直接拒绝；count 越界被夹到上限', async () => {
    let requested = '';
    const emptyQuery = await forwardNeighbors({ endpoint: 'https://proxy.example.com', query: '  ' });
    expect(emptyQuery).toEqual({ ok: false, reason: 'bad-endpoint' });

    await forwardNeighbors({
      endpoint: 'https://proxy.example.com',
      query: 'x',
      count: 99,
      fetchImpl: async (input) => {
        requested = String(input);
        return new Response('{"ok":true,"data":{"items":[]}}');
      },
    });
    expect(new URL(requested).searchParams.get('count')).toBe('8');
  });

  it('非 JSON / 缺 data 的服务端响应按空结果处理', async () => {
    const badJson = await forwardNeighbors({
      endpoint: 'https://proxy.example.com',
      query: 'x',
      fetchImpl: async () => new Response('not-json'),
    });
    expect(badJson).toEqual({ ok: false, reason: 'empty' });

    const missingData = await forwardNeighbors({
      endpoint: 'https://proxy.example.com',
      query: 'x',
      fetchImpl: async () => new Response('{"ok":true}'),
    });
    expect(missingData).toEqual({ ok: false, reason: 'empty' });
  });
});
