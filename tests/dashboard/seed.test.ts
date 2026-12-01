import { describe, expect, it } from 'vitest';
import { buildDemoPayload, createDemoDays, DEMO_DAYS, DEMO_KIND, parseDemoPayload } from '../../src/dashboard/seed';

const NOW = new Date(2026, 11, 2, 15, 0).getTime();

describe('演示足迹', () => {
  it('固定种子：两次生成完全一致，7 天且日期升序', () => {
    const first = createDemoDays(NOW);
    const second = createDemoDays(NOW);
    expect(first).toEqual(second);
    expect(first).toHaveLength(DEMO_DAYS);
    expect(first.map((day) => day.date)).toEqual([
      '2026-11-26',
      '2026-11-27',
      '2026-11-28',
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
    ]);
  });

  it('每天 3–5 篇，字段落在合法区间，含低进度样本', () => {
    const days = createDemoDays(NOW);
    const sessions = days.flatMap((day) => day.sessions);
    expect(sessions.length).toBeGreaterThanOrEqual(21);
    for (const item of sessions) {
      expect(item.contentId).toMatch(/^[0-9a-f]{16}$/);
      expect(item.dwellMs).toBeGreaterThan(0);
      expect(item.maxProgress).toBeGreaterThan(0);
      expect(item.maxProgress).toBeLessThanOrEqual(1);
      expect(item.paragraphsRead).toBeGreaterThanOrEqual(1);
      expect(item.endTs).toBeGreaterThan(item.startTs);
    }
    expect(sessions.some((item) => item.maxProgress < 0.3)).toBe(true);
  });

  it('parseDemoPayload 只认自己的 kind，坏数据当没有', () => {
    const payload = buildDemoPayload(NOW);
    expect(payload.kind).toBe(DEMO_KIND);
    const parsed = parseDemoPayload(payload);
    expect(parsed?.days).toHaveLength(DEMO_DAYS);
    expect(parseDemoPayload({ kind: 'other', days: payload.days })).toBeNull();
    expect(parseDemoPayload({ kind: DEMO_KIND, days: [] })).toBeNull();
    expect(parseDemoPayload(null)).toBeNull();
  });

  it('坏天 / 坏会话被跳过，seededAt 缺失记 0', () => {
    const parsed = parseDemoPayload({
      kind: DEMO_KIND,
      days: [
        null,
        { date: 'bad', sessions: 'x' },
        { date: '2026-12-02', sessions: [null, { contentId: 'x' }, { contentId: 'ok', title: 't', section: 's', startTs: 1, endTs: 2, maxProgress: 1, dwellMs: 1, paragraphsRead: 1 }] },
      ],
    });
    expect(parsed?.days).toEqual([
      {
        date: '2026-12-02',
        sessions: [{ contentId: 'ok', title: 't', section: 's', startTs: 1, endTs: 2, maxProgress: 1, dwellMs: 1, paragraphsRead: 1 }],
      },
    ]);
    expect(parsed?.seededAt).toBe(0);
  });
});
