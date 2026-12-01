import { describe, expect, it } from 'vitest';
import { outboundKeysOf, pickOutbound, MAX_PARAGRAPHS } from '../../src/shared/outbound';

const base = {
  contentId: '0123456789abcdef',
  title: '为什么读完这篇的人都没走',
  sessionId: '3f2b8c1e-9d4a-4b6f-8c2d-1a2b3c4d5e6f',
  paragraphs: ['第一段未读内容', '第二段未读内容'],
};

describe('出站白名单', () => {
  it('只保留四个字段', () => {
    const picked = pickOutbound(base);
    expect(picked).not.toBeNull();
    expect(outboundKeysOf(picked)).toEqual(['contentId', 'paragraphs', 'sessionId', 'title']);
  });

  it('身份/追踪类字段被丢弃', () => {
    const picked = pickOutbound({
      ...base,
      userId: 'u-1',
      nickname: '某人',
      avatar: 'https://x/y.png',
      cookie: 'z_c0=abc',
      authorization: 'Bearer x',
      history: ['https://zhihu.com/p/1'],
    });
    expect(picked).not.toBeNull();
    const serialized = JSON.stringify(picked);
    expect(serialized).not.toContain('u-1');
    expect(serialized).not.toContain('z_c0');
    expect(serialized).not.toContain('zhihu.com/p/1');
  });

  it('contentId 不是 16 位 hex → null', () => {
    expect(pickOutbound({ ...base, contentId: 'ABC' })).toBeNull();
    expect(pickOutbound({ ...base, contentId: '0123456789ABCDEF' })).toBeNull();
  });

  it('sessionId 不是 UUID → null', () => {
    expect(pickOutbound({ ...base, sessionId: 'session-1' })).toBeNull();
  });

  it('段落为空或全是非字符串 → null', () => {
    expect(pickOutbound({ ...base, paragraphs: [] })).toBeNull();
    expect(pickOutbound({ ...base, paragraphs: [1, null, {}] })).toBeNull();
  });

  it('非对象输入 → null', () => {
    expect(pickOutbound(null)).toBeNull();
    expect(pickOutbound('x')).toBeNull();
  });

  it('段落数被截到 40，空段落被剔除', () => {
    const many = Array.from({ length: 60 }, (_, i) => `第 ${i} 段`);
    const picked = pickOutbound({ ...base, paragraphs: ['', '   ', ...many] });
    expect(picked?.paragraphs).toHaveLength(MAX_PARAGRAPHS);
    expect(picked?.paragraphs[0]).toBe('第 0 段');
  });

  it('超长段落被截断到 1200 字', () => {
    const picked = pickOutbound({ ...base, paragraphs: ['字'.repeat(3000)] });
    expect(picked?.paragraphs[0]?.length).toBe(1200);
  });

  it('标题超长截断、缺省为空串', () => {
    expect(pickOutbound({ ...base, title: '标'.repeat(300) })?.title.length).toBe(120);
    expect(pickOutbound({ ...base, title: undefined })?.title).toBe('');
  });
});
