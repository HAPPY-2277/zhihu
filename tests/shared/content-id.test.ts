import { describe, expect, it } from 'vitest';
import { canonicalUrl, contentIdFromUrl, sha256Hex } from '../../src/shared/content-id';

describe('canonicalUrl', () => {
  it('去掉 query 与 hash，保留 path', () => {
    expect(canonicalUrl('https://zhuanlan.zhihu.com/p/713794852?utm_source=x#comments')).toBe(
      'https://zhuanlan.zhihu.com/p/713794852',
    );
  });

  it('无法解析的串退回手工截断，不把整串 query 喂进哈希', () => {
    expect(canonicalUrl('/p/1?x=2')).toBe('/p/1');
  });
});

describe('contentIdFromUrl', () => {
  it('等于 SHA-256(去参 URL) 的前 16 位小写 hex', async () => {
    const url = 'https://www.zhihu.com/question/123456/answer/987654?utm_medium=social';
    // 期望值由系统 sha256sum 独立算出，不拿实现自身的结果对照实现：
    // printf '%s' 'https://www.zhihu.com/question/123456/answer/987654' | sha256sum
    await expect(contentIdFromUrl(url)).resolves.toBe('f6661bb744f0ff35');
  });

  it('16 位小写 hex，且同一篇文章换 query 不换 id', async () => {
    const a = await contentIdFromUrl('https://zhuanlan.zhihu.com/p/713794852');
    const b = await contentIdFromUrl('https://zhuanlan.zhihu.com/p/713794852?share=1');
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(b).toBe(a);
  });

  it('不同文章 id 不同', async () => {
    const a = await contentIdFromUrl('https://zhuanlan.zhihu.com/p/1');
    const b = await contentIdFromUrl('https://zhuanlan.zhihu.com/p/2');
    expect(a).not.toBe(b);
  });

  it('sha256Hex 输出 64 位', async () => {
    await expect(sha256Hex('abc')).resolves.toHaveLength(64);
  });
});
