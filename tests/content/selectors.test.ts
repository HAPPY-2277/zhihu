/**
 * selectors.ts 的单测：shouldInject 与正文下限判定都是纯函数，是 1-2 / 1-9 的离线判定入口。
 */
import { describe, expect, it } from 'vitest';
import {
  MIN_PARAGRAPHS,
  MIN_TOTAL_CHARS,
  judgeEligibility,
  shouldInject,
} from '../../src/content/selectors';

describe('shouldInject', () => {
  it('回答页命中，query/hash 不影响判定', () => {
    expect(shouldInject('https://www.zhihu.com/question/15699983358/answer/2009216322739917246')).toBe(true);
    expect(
      shouldInject('https://www.zhihu.com/question/15699983358/answer/2009216322739917246?utm=1#comment'),
    ).toBe(true);
    expect(shouldInject('https://www.zhihu.com/question/1/answer/2/')).toBe(true);
  });

  it('专栏页命中', () => {
    expect(shouldInject('https://zhuanlan.zhihu.com/p/20635074')).toBe(true);
    expect(shouldInject('https://zhuanlan.zhihu.com/p/20635074?share=1')).toBe(true);
  });

  it('问题列表页、想法页、视频页、盐选页一律 false', () => {
    expect(shouldInject('https://www.zhihu.com/question/15699983358')).toBe(false);
    expect(shouldInject('https://www.zhihu.com/question/15699983358/answers/updated')).toBe(false);
    expect(shouldInject('https://www.zhihu.com/pin/1234567890')).toBe(false);
    expect(shouldInject('https://www.zhihu.com/zvideo/1234567890')).toBe(false);
    expect(shouldInject('https://www.zhihu.com/xen/market/remix/paid_column/123')).toBe(false);
    expect(shouldInject('https://www.zhihu.com/')).toBe(false);
  });

  it('回答 id 缺位、非数字、协议或域名不符都不注入', () => {
    expect(shouldInject('https://www.zhihu.com/question/1/answer/')).toBe(false);
    expect(shouldInject('https://www.zhihu.com/question/abc/answer/def')).toBe(false);
    expect(shouldInject('http://www.zhihu.com/question/1/answer/2')).toBe(false);
    expect(shouldInject('https://zhihu.com/question/1/answer/2')).toBe(false);
    expect(shouldInject('https://www.zhihu.com.evil.example/question/1/answer/2')).toBe(false);
    expect(shouldInject('https://zhuanlan.zhihu.com/p/abc')).toBe(false);
  });

  it('空串与非法 URL 不抛错', () => {
    expect(shouldInject('')).toBe(false);
    expect(shouldInject('not-a-url')).toBe(false);
    expect(shouldInject('   ')).toBe(false);
  });
});

describe('judgeEligibility', () => {
  const para = (chars: number) => ({ chars });
  const makeParagraphs = (count: number, chars: number) => Array.from({ length: count }, () => para(chars));

  it('零段落记 no-content（候选链与 body 降级都没拿到东西）', () => {
    expect(judgeEligibility([])).toEqual({ eligible: false, reason: 'no-content' });
  });

  it('段落数不足记 short', () => {
    expect(judgeEligibility(makeParagraphs(MIN_PARAGRAPHS - 1, 500))).toEqual({
      eligible: false,
      reason: 'short',
    });
  });

  it('字数不足 800 记 short（798 字）', () => {
    const paragraphs = makeParagraphs(MIN_PARAGRAPHS, 266);
    const total = paragraphs.reduce((sum, p) => sum + p.chars, 0);
    expect(total).toBe(MIN_TOTAL_CHARS - 2);
    expect(judgeEligibility(paragraphs).reason).toBe('short');
  });

  it('刚好达标（3 段 / 800 字）判为合格', () => {
    expect(judgeEligibility(makeParagraphs(3, 300))).toEqual({ eligible: true });
    expect(judgeEligibility(makeParagraphs(3, 267))).toEqual({ eligible: true });
  });

  it('合格结果不带 reason 字段', () => {
    const verdict = judgeEligibility(makeParagraphs(10, 100));
    expect('reason' in verdict).toBe(false);
  });
});
