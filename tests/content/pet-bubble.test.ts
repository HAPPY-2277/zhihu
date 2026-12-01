// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUBBLE_DEFAULT_MS, BUBBLE_MAX_CHARS, createBubble, truncateBubble } from '../../src/content/pet/bubble';

describe('truncateBubble', () => {
  it('不超长时原样返回并去掉首尾空白', () => {
    expect(truncateBubble('  眼睛歇会儿？  ')).toBe('眼睛歇会儿？');
  });

  it('超长按字数截断并补省略号', () => {
    const text = '这是一句明显超过十八个字的气泡文案用来验证截断行为是否正确';
    const out = truncateBubble(text);
    expect(Array.from(out)).toHaveLength(BUBBLE_MAX_CHARS);
    expect(out.endsWith('…')).toBe(true);
  });

  it('空串不抛错', () => {
    expect(truncateBubble('')).toBe('');
  });

  it('按字符而不是码元截断，emoji 不被切半', () => {
    const out = truncateBubble('🐱'.repeat(30));
    expect(Array.from(out)).toHaveLength(BUBBLE_MAX_CHARS);
  });
});

describe('createBubble', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('show 上屏，3.5s 后自动收起', () => {
    const bubble = createBubble(document);
    bubble.show('眼睛歇会儿？', 'warm');
    expect(bubble.isVisible()).toBe(true);
    expect(bubble.element.textContent).toBe('眼睛歇会儿？');
    expect(bubble.element.dataset.tone).toBe('warm');
    vi.advanceTimersByTime(BUBBLE_DEFAULT_MS);
    expect(bubble.isVisible()).toBe(false);
  });

  it('再次 show 会重置计时，不提前消失', () => {
    const bubble = createBubble(document);
    bubble.show('第一次');
    vi.advanceTimersByTime(BUBBLE_DEFAULT_MS - 500);
    bubble.show('第二次');
    vi.advanceTimersByTime(BUBBLE_DEFAULT_MS - 500);
    expect(bubble.isVisible()).toBe(true);
    vi.advanceTimersByTime(500);
    expect(bubble.isVisible()).toBe(false);
  });

  it('hide 立即收起，destroy 后不再响应 show', () => {
    const bubble = createBubble(document);
    bubble.show('随便说点什么');
    bubble.hide();
    expect(bubble.isVisible()).toBe(false);
    bubble.destroy();
    bubble.show('销毁后不该出现');
    expect(bubble.isVisible()).toBe(false);
  });
});
