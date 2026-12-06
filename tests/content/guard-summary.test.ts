import { describe, expect, it } from 'vitest';
import {
  createGuardSummaryCache,
  labelGuardSummary,
  PREWARM_MAX_PER_PAGE,
  PREWARM_MAX_PROGRESS,
  PREWARM_MIN_PROGRESS,
  summaryBucketOf,
} from '../../src/content/guard-summary';

describe('守护总结预生成缓存', () => {
  it('桶口径与引子缓存一致：floor(p*10)，1 落 10', () => {
    expect(summaryBucketOf(0.35)).toBe(3);
    expect(summaryBucketOf(0.99)).toBe(9);
    expect(summaryBucketOf(1)).toBe(10);
    expect(summaryBucketOf(0)).toBe(0);
  });

  it('区间外不预热：5% 之前没读进去，95% 之后是收尾', () => {
    const cache = createGuardSummaryCache();
    expect(cache.needs(PREWARM_MIN_PROGRESS - 0.001)).toBe(false);
    expect(cache.needs(PREWARM_MIN_PROGRESS)).toBe(true);
    expect(cache.needs(PREWARM_MAX_PROGRESS)).toBe(true);
    expect(cache.needs(PREWARM_MAX_PROGRESS + 0.01)).toBe(false);
  });

  it('同一桶只预热一次，未结算前也不重复发起', () => {
    const cache = createGuardSummaryCache();
    expect(cache.needs(0.42)).toBe(true);
    cache.begin(0.42);
    expect(cache.needs(0.49)).toBe(false); // 同桶，已在跑
    cache.settle(4, { text: '后头有个转折', source: 'llm', bucket: 4 });
    expect(cache.needs(0.42)).toBe(false); // 同桶，已经有结果
    expect(cache.needs(0.51)).toBe(true); // 新桶
  });

  it('get 只返回当前桶已结算的总结，别的桶即便有也不串', () => {
    const cache = createGuardSummaryCache();
    cache.begin(0.25);
    cache.settle(2, { text: '后面那说法跟直觉拧着', source: 'llm', bucket: 2 });
    expect(cache.get(0.28)?.text).toBe('后面那说法跟直觉拧着');
    expect(cache.get(0.35)).toBeNull();
    expect(cache.get(0.01)).toBeNull(); // 区间外
  });

  it('次数上限到顶后不再预热：直答连续 8 次会限流', () => {
    const cache = createGuardSummaryCache();
    for (let i = 0; i < PREWARM_MAX_PER_PAGE; i += 1) {
      const progress = (i + 1) / 10;
      expect(cache.needs(progress)).toBe(true);
      cache.begin(progress);
      cache.settle(summaryBucketOf(progress), null);
    }
    expect(cache.stats.calls).toBe(PREWARM_MAX_PER_PAGE);
    expect(cache.needs(0.95)).toBe(false);
  });

  it('额度打穿后整篇停手，但已算好的总结仍可读', () => {
    const cache = createGuardSummaryCache();
    cache.begin(0.35);
    cache.settle(3, { text: '后头这段值一读', source: 'llm', bucket: 3 });
    cache.stop();
    expect(cache.needs(0.55)).toBe(false);
    expect(cache.get(0.35)?.text).toBe('后头这段值一读');
    expect(cache.stats.stopped).toBe(true);
  });

  it('R06：非模型产出必须带演示标注，模型产出原样展示', () => {
    expect(labelGuardSummary({ text: '后头有转折', source: 'llm', bucket: 3 })).toBe('后头有转折');
    expect(labelGuardSummary({ text: '后头有转折', source: 'template', bucket: 3 })).toBe('［演示］后头有转折');
    expect(labelGuardSummary({ text: '先别急着走', source: 'fallback', bucket: 3 })).toBe('［演示］先别急着走');
  });

  it('非法进度不预热也不返回', () => {
    const cache = createGuardSummaryCache();
    expect(cache.needs(Number.NaN)).toBe(false);
    expect(cache.get(Number.NaN)).toBeNull();
  });
});
