import { describe, expect, it } from 'vitest';
import { createNeighborsHandler, mapSearchItems } from '../../server/neighbors.ts';

const SEARCH_BODY = {
  Code: 0,
  Message: 'success',
  Data: {
    HasMore: false,
    SearchHashId: '1',
    Items: [
      {
        Title: 'RAG 评测方法综述',
        Url: 'https://zhuanlan.zhihu.com/p/123456789?utm_source=x',
        ContentText: '本文介绍了主流 RAG 评测框架……',
        VoteUpCount: 128,
        CommentCount: 15,
        AuthorName: '张三',
      },
      { Title: '', Url: 'https://zhuanlan.zhihu.com/p/2' },
      { Title: '外链', Url: 'https://example.com/p/3' },
      { Title: '第二条', Url: 'https://www.zhihu.com/question/1/answer/2' },
    ],
  },
};

describe('mapSearchItems', () => {
  it('只映射合法条目，按上限截断', () => {
    const items = mapSearchItems(SEARCH_BODY, 5);
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({
      title: 'RAG 评测方法综述',
      url: 'https://zhuanlan.zhihu.com/p/123456789?utm_source=x',
      excerpt: '本文介绍了主流 RAG 评测框架……',
      votes: 128,
      comments: 15,
      author: '张三',
    });
    expect(mapSearchItems(SEARCH_BODY, 1)).toHaveLength(1);
  });

  it('坏结构返回空数组', () => {
    expect(mapSearchItems(null, 5)).toEqual([]);
    expect(mapSearchItems({ Code: 1 }, 5)).toEqual([]);
  });
});

describe('createNeighborsHandler', () => {
  const url = 'https://proxy.example.com/neighbors?q=%E5%A4%A7%E6%A8%A1%E5%9E%8B&count=3';

  it('缺密钥返回 500 server-config，不请求上游', async () => {
    let called = false;
    const handler = createNeighborsHandler({
      env: {},
      fetchImpl: async () => {
        called = true;
        return new Response('{}');
      },
    });
    const response = await handler(new Request(url));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, error: 'server-config' });
    expect(called).toBe(false);
  });

  it('成功时带 Bearer 与时间戳，返回公开展示字段', async () => {
    let authorization = '';
    let timestamp = '';
    let upstream = '';
    const handler = createNeighborsHandler({
      env: { ZHIHU_ACCESS_SECRET: 'secret-value' },
      now: () => 1_700_000_000_000,
      fetchImpl: async (input, init) => {
        upstream = String(input);
        const headers = new Headers(init?.headers);
        authorization = headers.get('authorization') ?? '';
        timestamp = headers.get('x-request-timestamp') ?? '';
        return new Response(JSON.stringify(SEARCH_BODY), { status: 200 });
      },
    });
    const response = await handler(new Request(url));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; data: { items: unknown[] } };
    expect(body.ok).toBe(true);
    expect(body.data.items).toHaveLength(2);
    expect(authorization).toBe('Bearer secret-value');
    expect(timestamp).toBe('1700000000');
    expect(new URL(upstream).searchParams.get('Query')).toBe('大模型');
    expect(new URL(upstream).searchParams.get('Count')).toBe('3');
  });

  it('参数为空 / 方法不对 / 上游失败都返回明确状态码', async () => {
    const handler = createNeighborsHandler({ env: { ZHIHU_ACCESS_SECRET: 's' } });
    expect((await handler(new Request('https://proxy.example.com/neighbors'))).status).toBe(400);
    expect((await handler(new Request(url, { method: 'POST' }))).status).toBe(405);
    expect((await handler(new Request(url, { method: 'OPTIONS' }))).status).toBe(204);

    const failing = createNeighborsHandler({
      env: { ZHIHU_ACCESS_SECRET: 's' },
      fetchImpl: async () => new Response('{}', { status: 500 }),
    });
    expect((await failing(new Request(url))).status).toBe(502);

    const codeError = createNeighborsHandler({
      env: { ZHIHU_ACCESS_SECRET: 's' },
      fetchImpl: async () => new Response(JSON.stringify({ Code: 20001 })),
    });
    expect((await codeError(new Request(url))).status).toBe(502);
  });
});
