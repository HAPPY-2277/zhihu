import { describe, expect, it } from 'vitest';
import { aggregateDay } from '../../src/shared/footprint';
import type { FootprintDay, FootprintSession } from '../../src/shared/types';
import {
  buildLayout,
  GALAXY_RING_RADIUS,
  hitTest,
  ORBIT_INNER,
  ORBIT_OUTER,
  STAR_MAX_RADIUS,
  STAR_MIN_RADIUS,
} from '../../src/dashboard/scene/layout';

const DATE = '2026-12-02';
const dayStart = new Date(2026, 11, 2, 0, 0, 0).getTime();

function session(overrides: Partial<FootprintSession> = {}): FootprintSession {
  return {
    contentId: 'aaaaaaaaaaaaaaaa',
    title: '一篇文章',
    section: '科技',
    startTs: dayStart + 12 * 3_600_000,
    endTs: dayStart + 12 * 3_600_000 + 60_000,
    maxProgress: 0.5,
    dwellMs: 60_000,
    paragraphsRead: 4,
    ...overrides,
  };
}

function day(sessions: FootprintSession[]): FootprintDay {
  return { date: DATE, sessions };
}

describe('buildLayout', () => {
  it('空日返回空布局，不生成星系（验收 4-6 的数据侧）', () => {
    const layout = buildLayout(aggregateDay(day([])));
    expect(layout.empty).toBe(true);
    expect(layout.galaxies).toEqual([]);
    expect(layout.stars).toEqual([]);
    expect(layout.extent).toBe(0);
  });

  it('分区 = 星系，帖子 = 星球；半径 ∝ 停留、亮度 ∝ 完读率', () => {
    const layout = buildLayout(
      aggregateDay(
        day([
          session({ contentId: 'a', section: '科技', dwellMs: 60_000, maxProgress: 1 }),
          session({ contentId: 'b', section: '科技', dwellMs: 15_000, maxProgress: 0.2 }),
          session({ contentId: 'c', section: '心理', dwellMs: 30_000, maxProgress: 0.5 }),
        ]),
      ),
    );
    expect(layout.empty).toBe(false);
    expect(layout.galaxies.map((galaxy) => galaxy.section)).toEqual(['科技', '心理']);
    expect(layout.galaxies[0]?.stars).toHaveLength(2);

    const a = layout.stars.find((star) => star.contentId === 'a');
    const b = layout.stars.find((star) => star.contentId === 'b');
    expect(a?.radius).toBe(STAR_MAX_RADIUS);
    expect(b?.radius).toBeGreaterThanOrEqual(STAR_MIN_RADIUS);
    expect(a?.radius).toBeGreaterThan(b?.radius ?? 0);
    expect(a?.brightness).toBeCloseTo(1);
    expect(b?.brightness).toBeCloseTo(0.3 + 0.7 * 0.2);
  });

  it('轨道 = 当日时间轴：越晚的星球离星系中心越远', () => {
    const layout = buildLayout(
      aggregateDay(
        day([
          session({ contentId: 'early', startTs: dayStart + 60_000 }),
          session({ contentId: 'noon', startTs: dayStart + 12 * 3_600_000 }),
          session({ contentId: 'late', startTs: dayStart + 23 * 3_600_000 }),
        ]),
      ),
    );
    const orbitOf = (id: string): number => layout.stars.find((star) => star.contentId === id)?.orbit ?? -1;
    expect(orbitOf('early')).toBeGreaterThanOrEqual(ORBIT_INNER);
    expect(orbitOf('early')).toBeLessThan(ORBIT_INNER + 0.1);
    expect(orbitOf('noon')).toBeGreaterThan(orbitOf('early'));
    expect(orbitOf('late')).toBeLessThanOrEqual(ORBIT_OUTER);
    expect(orbitOf('late')).toBeGreaterThan(orbitOf('noon'));
  });

  it('多个星系均匀排在环上，单个星系放正中', () => {
    const single = buildLayout(aggregateDay(day([session()])));
    expect(single.galaxies[0]?.x).toBe(0);
    expect(single.galaxies[0]?.z).toBe(0);

    const multi = buildLayout(
      aggregateDay(
        day([
          session({ contentId: 'a', section: '科技' }),
          session({ contentId: 'b', section: '心理' }),
          session({ contentId: 'c', section: '历史' }),
        ]),
      ),
    );
    const radius = Math.hypot(multi.galaxies[0]?.x ?? 0, multi.galaxies[0]?.z ?? 0);
    expect(radius).toBeCloseTo(GALAXY_RING_RADIUS, 5);
    const angles = multi.galaxies.map((galaxy) => Math.atan2(galaxy.z, galaxy.x));
    expect(new Set(angles.map((angle) => angle.toFixed(3))).size).toBe(3);
  });

  it('hitTest 命中最近的星球，容差之外返回 null', () => {
    const layout = buildLayout(aggregateDay(day([session({ contentId: 'only' })])));
    const star = layout.stars[0];
    expect(star).toBeDefined();
    if (!star) return;
    expect(hitTest(layout, { x: star.x, z: star.z }, 0)?.contentId).toBe('only');
    expect(hitTest(layout, { x: star.x + star.radius + 50, z: star.z }, 1)).toBeNull();
  });

  it('坏日期不抛错，按当天 0 点起算', () => {
    const layout = buildLayout(
      { ...aggregateDay(day([session()])), date: 'not-a-date' },
      { dayStart: 0 },
    );
    expect(layout.stars).toHaveLength(1);
    const fallback = buildLayout({ ...aggregateDay(day([session()])), date: 'not-a-date' });
    expect(fallback.stars[0]?.timeline).toBe(1);
    expect(hitTest(buildLayout(aggregateDay(day([]))), { x: 0, z: 0 }, 1)).toBeNull();
  });
});
