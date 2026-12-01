import { describe, expect, it } from 'vitest';
import {
  MAX_DAY_SESSIONS,
  aggregateDay,
  aggregateWeek,
  dayKeyOf,
  footprintKeyOf,
  isFootprintKey,
  isEmptyAggregate,
  mergeSession,
  parseFootprintDay,
  pruneFootprintKeys,
  rhythmOf,
} from '../../src/shared/footprint';
import type { FootprintDay, FootprintSession } from '../../src/shared/types';

function session(overrides: Partial<FootprintSession> = {}): FootprintSession {
  return {
    contentId: 'aaaaaaaaaaaaaaaa',
    title: '一篇文章',
    section: '科技',
    startTs: 1_000,
    endTs: 61_000,
    maxProgress: 0.5,
    dwellMs: 60_000,
    paragraphsRead: 12,
    ...overrides,
  };
}

function day(sessions: FootprintSession[], date = '2026-12-02'): FootprintDay {
  return { date, sessions };
}

describe('dayKeyOf / footprintKeyOf', () => {
  it('按本地时区切日，补零', () => {
    const ts = new Date(2026, 0, 5, 23, 30).getTime();
    expect(dayKeyOf(ts)).toBe('2026-01-05');
    expect(footprintKeyOf(ts)).toBe('footprints:2026-01-05');
  });

  it('isFootprintKey 只认 footprints:YYYY-MM-DD', () => {
    expect(isFootprintKey('footprints:2026-12-02')).toBe(true);
    expect(isFootprintKey('footprints:2026-12-2')).toBe(false);
    expect(isFootprintKey('settings')).toBe(false);
    expect(isFootprintKey('hookCache:abc:1')).toBe(false);
  });
});

describe('parseFootprintDay', () => {
  it('坏值当空日，不抛错', () => {
    expect(parseFootprintDay(null, '2026-12-02')).toEqual({ date: '2026-12-02', sessions: [] });
    expect(parseFootprintDay({ sessions: 'x' }, '2026-12-02').sessions).toEqual([]);
  });

  it('丢弃字段缺失或越界的会话，保留合法的', () => {
    const parsed = parseFootprintDay(
      {
        sessions: [
          session(),
          { ...session({ contentId: 'b' }), maxProgress: 2 },
          { ...session({ contentId: 'c' }), dwellMs: -1 },
          { ...session({ contentId: 'd' }), endTs: 1 },
          { contentId: '' },
          null,
        ],
      },
      '2026-12-02',
    );
    expect(parsed.sessions.map((item) => item.contentId)).toEqual(['aaaaaaaaaaaaaaaa']);
  });
});

describe('mergeSession', () => {
  it('同篇合并：停留相加、进度取大、起止取并集', () => {
    const base = day([session()]);
    const merged = mergeSession(base, session({ startTs: 500, endTs: 90_000, maxProgress: 0.8, dwellMs: 30_000 }));
    expect(merged.sessions).toHaveLength(1);
    const only = merged.sessions[0];
    expect(only?.dwellMs).toBe(90_000);
    expect(only?.maxProgress).toBe(0.8);
    expect(only?.startTs).toBe(500);
    expect(only?.endTs).toBe(90_000);
  });

  it('不同篇追加；超过单日上限时丢最旧的', () => {
    let current = day([]);
    for (let i = 0; i < MAX_DAY_SESSIONS + 3; i += 1) {
      current = mergeSession(current, session({ contentId: `id-${i}`, title: `第${i}篇` }));
    }
    expect(current.sessions).toHaveLength(MAX_DAY_SESSIONS);
    expect(current.sessions[0]?.contentId).toBe('id-3');
  });

  it('空标题时保留旧标题，不把已有标题清空', () => {
    const merged = mergeSession(day([session({ title: '旧标题' })]), session({ title: '' }));
    expect(merged.sessions[0]?.title).toBe('旧标题');
  });
});

describe('aggregateDay', () => {
  it('汇总停留、完读率、分区 Top3 与最长星球', () => {
    const aggregate = aggregateDay(
      day([
        session({ contentId: 'a', section: '科技', dwellMs: 60_000, maxProgress: 1 }),
        session({ contentId: 'b', section: '科技', dwellMs: 30_000, maxProgress: 0.6 }),
        session({ contentId: 'c', section: '心理', dwellMs: 91_000, maxProgress: 0.3 }),
        session({ contentId: 'd', section: '历史', dwellMs: 10_000, maxProgress: 0.95 }),
        session({ contentId: 'e', section: '电影', dwellMs: 5_000, maxProgress: 0.4 }),
      ]),
    );
    expect(aggregate.sessionCount).toBe(5);
    expect(aggregate.totalDwellMs).toBe(196_000);
    expect(aggregate.avgProgress).toBeCloseTo((1 + 0.6 + 0.3 + 0.95 + 0.4) / 5);
    expect(aggregate.topSections.map((item) => item.section)).toEqual(['心理', '科技', '历史']);
    expect(aggregate.topSections[1]).toEqual({ section: '科技', dwellMs: 90_000, sessions: 2 });
    expect(aggregate.longest?.contentId).toBe('c');
    expect(aggregate.stars.map((star) => star.contentId)).toEqual(['c', 'a', 'b', 'd', 'e']);
    expect(aggregate.completion).toEqual({ finished: 2, skimmed: 1, abandoned: 2 });
  });

  it('空日：0 篇、无最长星球，isEmptyAggregate 为真（验收 4-6）', () => {
    const aggregate = aggregateDay(day([]));
    expect(aggregate.sessionCount).toBe(0);
    expect(aggregate.avgProgress).toBe(0);
    expect(aggregate.longest).toBeNull();
    expect(aggregate.topSections).toEqual([]);
    expect(isEmptyAggregate(aggregate)).toBe(true);
  });

  it('分区名相同但大小写不同的不合并（知乎分区是中文，不做归一化）', () => {
    const aggregate = aggregateDay(day([session({ section: 'AI' }), session({ contentId: 'x', section: 'ai' })]));
    expect(aggregate.topSections).toHaveLength(2);
  });

  it('阅读节奏按段/分钟分三档，三项之和等于会话数', () => {
    const aggregate = aggregateDay(
      day([
        session({ contentId: 'slow', dwellMs: 60_000, paragraphsRead: 1 }),
        session({ contentId: 'steady', dwellMs: 60_000, paragraphsRead: 4 }),
        session({ contentId: 'fast', dwellMs: 60_000, paragraphsRead: 10 }),
        session({ contentId: 'zero', dwellMs: 0, paragraphsRead: 0 }),
      ]),
    );
    expect(aggregate.rhythm).toEqual({ immersive: 2, steady: 1, skimming: 1 });
    expect(aggregate.avgParagraphsPerMin).toBeCloseTo(15 / 3);
  });

  it('rhythmOf 的边界：低于 2 段/分算沉浸，6 段/分仍算匀速', () => {
    expect(rhythmOf(session({ dwellMs: 60_000, paragraphsRead: 1.9 }))).toBe('immersive');
    expect(rhythmOf(session({ dwellMs: 60_000, paragraphsRead: 2 }))).toBe('steady');
    expect(rhythmOf(session({ dwellMs: 60_000, paragraphsRead: 6 }))).toBe('steady');
    expect(rhythmOf(session({ dwellMs: 60_000, paragraphsRead: 6.1 }))).toBe('skimming');
  });
});

describe('aggregateWeek', () => {
  const now = new Date(2026, 11, 2, 10, 0).getTime();

  it('按日期升序补零，缺数据的日子仍在折线上', () => {
    const week = aggregateWeek(
      [
        day([session({ section: '科技', dwellMs: 60_000, maxProgress: 1 })], '2026-11-30'),
        day([session({ contentId: 'b', section: '心理', dwellMs: 30_000, maxProgress: 0.5 })], '2026-12-02'),
      ],
      now,
      3,
    );
    expect(week.days.map((point) => point.date)).toEqual(['2026-11-30', '2026-12-01', '2026-12-02']);
    expect(week.days[1]).toEqual({ date: '2026-12-01', dwellMs: 0, sessions: 0, articles: 0 });
    expect(week.totals).toEqual({ dwellMs: 90_000, sessions: 2, articles: 2, avgProgress: 0.75 });
    expect(week.sections.map((item) => item.section)).toEqual(['科技', '心理']);
  });

  it('全空也返回完整的天列表，totals 归零', () => {
    const week = aggregateWeek([], now, 7);
    expect(week.days).toHaveLength(7);
    expect(week.totals).toEqual({ dwellMs: 0, sessions: 0, articles: 0, avgProgress: 0 });
    expect(week.sections).toEqual([]);
  });
});

describe('pruneFootprintKeys', () => {
  const now = new Date(2026, 11, 2, 10, 0).getTime();

  it('删 14 天前的 key，保留 14 天内的', () => {
    const stale = pruneFootprintKeys(
      ['footprints:2026-11-17', 'footprints:2026-11-18', 'footprints:2026-12-02', 'settings'],
      now,
    );
    // 保留区间是「今天 + 前 13 天」= 11-19 起，11-18 已是第 15 天
    expect(stale).toEqual(['footprints:2026-11-17', 'footprints:2026-11-18']);
  });

  it('14 天整的边界算保留（按本地日切）', () => {
    // 2026-12-02 减 13 天 = 2026-11-19 为保留下限，11-18 越界
    expect(pruneFootprintKeys(['footprints:2026-11-19', 'footprints:2026-11-18'], now)).toEqual([
      'footprints:2026-11-18',
    ]);
  });
});
