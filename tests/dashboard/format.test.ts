import { describe, expect, it } from 'vitest';
import { formatDwell, formatPercent, shortDate, timeOfDayRatio, truncateChars, weekdayOf } from '../../src/dashboard/format';

describe('formatDwell', () => {
  it('按量级切换秒 / 分钟 / 小时', () => {
    expect(formatDwell(9_000)).toBe('9 秒');
    expect(formatDwell(47 * 60_000)).toBe('47 分钟');
    expect(formatDwell(60 * 60_000)).toBe('1 小时');
    expect(formatDwell(72 * 60_000)).toBe('1 小时 12 分');
  });

  it('负数按 0 处理，不出现「-3 秒」', () => {
    expect(formatDwell(-1)).toBe('0 秒');
  });
});

describe('formatPercent / truncateChars', () => {
  it('夹到 0..1，按位数取整', () => {
    expect(formatPercent(0.456, 1)).toBe('45.6%');
    expect(formatPercent(1.4)).toBe('100%');
    expect(formatPercent(Number.NaN)).toBe('0%');
  });

  it('按码点截断并补省略号，不劈开字符', () => {
    expect(truncateChars('一二三四五', 3)).toBe('一二…');
    expect(truncateChars('短', 3)).toBe('短');
    expect(truncateChars('😀😀😀', 2)).toBe('😀…');
    expect(truncateChars('abc', 0)).toBe('…');
  });
});

describe('时间工具', () => {
  it('timeOfDayRatio 夹在 0..1', () => {
    const dayStart = new Date(2026, 11, 2, 0, 0, 0).getTime();
    expect(timeOfDayRatio(dayStart, dayStart)).toBe(0);
    expect(timeOfDayRatio(dayStart + 12 * 3_600_000, dayStart)).toBeCloseTo(0.5);
    expect(timeOfDayRatio(dayStart + 48 * 3_600_000, dayStart)).toBe(1);
    expect(timeOfDayRatio(dayStart - 10_000, dayStart)).toBe(0);
    expect(timeOfDayRatio(Number.NaN, dayStart)).toBe(0);
  });

  it('短日期与星期', () => {
    expect(shortDate('2026-12-02')).toBe('12/02');
    expect(shortDate('bad')).toBe('bad');
    expect(weekdayOf('2026-12-02')).toBe('周三');
    expect(weekdayOf('bad')).toBe('');
  });
});
