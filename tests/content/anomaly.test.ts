// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { createFailureLayer, failureCopy } from '../../src/content/anomaly';

describe('failureCopy', () => {
  it('四类页面侧失败都有标题、说明与重试文案', () => {
    for (const kind of ['parse', 'timeout', 'quota', 'empty'] as const) {
      const copy = failureCopy(kind);
      expect(copy.title.length).toBeGreaterThan(0);
      expect(copy.body.length).toBeGreaterThan(0);
      expect(copy.retry.length).toBeGreaterThan(0);
      // 提示语不许出现「再看看？」这类空泛挽留（AGENTS §5 文案条）
      expect(copy.body).not.toContain('再看看');
    }
  });

  it('四类文案互不相同：同一句话套四个场景等于没提示', () => {
    const titles = new Set(['parse', 'timeout', 'quota', 'empty'].map((kind) => failureCopy(kind as never).title));
    expect(titles.size).toBe(4);
  });
});

describe('createFailureLayer', () => {
  it('同一类失败重复通知只保留一张卡', () => {
    const layer = createFailureLayer(document);
    layer.show('timeout', { onRetry: () => undefined });
    layer.show('timeout', { onRetry: () => undefined });
    const host = document.getElementById('zhpet-failure-host');
    expect(host?.shadowRoot?.querySelectorAll('.zhpet-failure').length).toBe(1);
    layer.destroy();
  });

  it('换一类失败会替换旧卡，点击重试后卡片收起并回调', () => {
    const layer = createFailureLayer(document);
    let retried = 0;
    layer.show('timeout', { onRetry: () => undefined });
    layer.show('quota', { onRetry: () => (retried += 1) });
    const cards = document.querySelectorAll('#zhpet-failure-host');
    expect(cards.length).toBe(1);
    const shadow = document.getElementById('zhpet-failure-host')?.shadowRoot;
    expect(shadow?.querySelectorAll('.zhpet-failure').length).toBe(1);
    expect(shadow?.querySelector('.zhpet-failure')?.getAttribute('data-kind')).toBe('quota');
    (shadow?.querySelector('[data-action="retry"]') as HTMLButtonElement | null)?.click();
    expect(retried).toBe(1);
    expect(shadow?.querySelectorAll('.zhpet-failure').length).toBe(0);
    expect(layer.current()).toBeNull();
    layer.destroy();
  });

  it('destroy 后宿主从文档里摘掉', () => {
    const layer = createFailureLayer(document);
    layer.show('parse', { onRetry: () => undefined });
    layer.destroy();
    expect(document.getElementById('zhpet-failure-host')).toBeNull();
  });
});
