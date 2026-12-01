import { describe, expect, it } from 'vitest';
import { aggregateDay } from '../../src/shared/footprint';
import type { FootprintDay, FootprintSession } from '../../src/shared/types';
import { interpretDay, PORTRAIT_MAX_CHARS } from '../../src/dashboard/interpret';

function session(overrides: Partial<FootprintSession> = {}): FootprintSession {
  return {
    contentId: 'aaaaaaaaaaaaaaaa',
    title: '大模型推理成本是怎么降下来的',
    section: '科技',
    startTs: new Date(2026, 11, 2, 10, 0).getTime(),
    endTs: new Date(2026, 11, 2, 10, 30).getTime(),
    maxProgress: 0.8,
    dwellMs: 30 * 60_000,
    paragraphsRead: 20,
    ...overrides,
  };
}

function day(sessions: FootprintSession[]): FootprintDay {
  return { date: '2026-12-02', sessions };
}

describe('interpretDay', () => {
  it('空数据只给引导，不编三条洞察（验收 4-6）', () => {
    const result = interpretDay(aggregateDay(day([])));
    expect(result.source).toBe('empty');
    expect(result.insights).toEqual([]);
    expect(result.portrait).toContain('还没有足迹');
  });

  it('正常数据给出 ≤40 字画像与恰好三条洞察', () => {
    const result = interpretDay(
      aggregateDay(
        day([
          session({ contentId: 'a', section: '科技', dwellMs: 47 * 60_000, maxProgress: 0.9 }),
          session({ contentId: 'b', section: '科技', dwellMs: 10 * 60_000, maxProgress: 0.15 }),
          session({ contentId: 'c', section: '心理', dwellMs: 8 * 60_000, maxProgress: 0.6 }),
        ]),
      ),
    );
    expect(result.source).toBe('local-rules');
    expect(Array.from(result.portrait).length).toBeLessThanOrEqual(PORTRAIT_MAX_CHARS);
    expect(result.portrait).toContain('科技');
    expect(result.insights).toHaveLength(3);
    expect(result.insights[0]).toContain('88%');
    expect(result.insights[1]).toContain('1 颗星球');
  });

  it('只有一篇也不硬凑第四条，仍然给三条且都来自数据', () => {
    const result = interpretDay(
      aggregateDay(day([session({ title: '', maxProgress: 0, paragraphsRead: 0, dwellMs: 2_000 })])),
    );
    expect(result.insights).toHaveLength(3);
    expect(result.insights[0]).toContain('100%');
    expect(result.insights[2]).toMatch(/停留最久/);
  });

  it('超长标题与分区名按码点截断，不撑破画像', () => {
    const result = interpretDay(
      aggregateDay(
        day([
          session({
            section: '一个特别特别长的分区名字',
            title: '这是一个非常非常非常非常非常非常长的标题用来测试截断逻辑',
            dwellMs: 6 * 60_000,
          }),
        ]),
      ),
    );
    expect(Array.from(result.portrait).length).toBeLessThanOrEqual(PORTRAIT_MAX_CHARS);
    expect(result.insights.join('')).not.toContain('非常非常非常非常非常非常长');
  });
});
