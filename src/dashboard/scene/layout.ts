import { isEmptyAggregate, type DayAggregate, type FootprintStar } from '../../shared/footprint';
import { timeOfDayRatio } from '../format';

/**
 * 星系布局（T4-4）：纯函数，3D 与 2D 渲染器共用同一份坐标。
 * 判定口径（plan §2.4）：分区 = 星系，帖子 = 星球，半径 ∝ 停留，亮度 ∝ 完读率，轨道 = 当日时间轴。
 * 这里只算「在哪、多大、多亮」，不碰 Three.js / Canvas，换渲染器不需要改一行布局。
 */

/** 星系中心排布半径；星球轨道再叠在外面，两个数一起决定画面范围 */
export const GALAXY_RING_RADIUS = 52;
/** 轨道内径与外径：00:00 落在内圈，24:00 落在外圈 */
export const ORBIT_INNER = 9;
export const ORBIT_OUTER = 32;
/** 星球半径上下限（世界单位）；下限别太小，投影到屏幕后还要能点中 */
export const STAR_MIN_RADIUS = 2.2;
export const STAR_MAX_RADIUS = 7.2;

export interface LayoutStar {
  contentId: string;
  title: string;
  section: string;
  dwellMs: number;
  progress: number;
  startTs: number;
  /** 世界坐标（XZ 平面，Y 恒为 0；相机在上方俯视） */
  x: number;
  z: number;
  /** 轨道半径（只用于画轨道线与命中判定） */
  orbit: number;
  /** 星球半径，∝ sqrt(停留时长)：用平方根压一下长尾，否则一篇文章会吃掉整个星系 */
  radius: number;
  /** 0..1，∝ 完读率；渲染层映射成透明度/发光强度 */
  brightness: number;
  /** 当日时间轴位置 0..1 */
  timeline: number;
  palette: number;
}

export interface LayoutGalaxy {
  section: string;
  x: number;
  z: number;
  dwellMs: number;
  stars: LayoutStar[];
  palette: number;
}

export interface SceneLayout {
  date: string;
  galaxies: LayoutGalaxy[];
  stars: LayoutStar[];
  /** 画面半径，相机与 2D 缩放据此取景 */
  extent: number;
  maxDwellMs: number;
  empty: boolean;
}

export interface LayoutOptions {
  /** 覆盖「一天从几点开始」的判定；缺省用 date 的本地 00:00 */
  dayStart?: number;
}

/** 黄金角：同星系内的星球按它散开，不会排成一条直线，也不需要随机数 */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

function dayStartOf(date: string): number {
  const parsed = new Date(`${date}T00:00:00`);
  return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
}

function starRadius(dwellMs: number, maxDwellMs: number): number {
  const ratio = maxDwellMs <= 0 ? 0 : Math.min(1, Math.max(0, dwellMs / maxDwellMs));
  return STAR_MIN_RADIUS + (STAR_MAX_RADIUS - STAR_MIN_RADIUS) * Math.sqrt(ratio);
}

export function buildLayout(aggregate: DayAggregate, options: LayoutOptions = {}): SceneLayout {
  if (isEmptyAggregate(aggregate)) {
    return { date: aggregate.date, galaxies: [], stars: [], extent: 0, maxDwellMs: 0, empty: true };
  }

  const dayStart = options.dayStart ?? dayStartOf(aggregate.date);
  const maxDwellMs = aggregate.stars.reduce((max, star) => Math.max(max, star.dwellMs), 0);

  // 星系顺序按 Top 分区排（停留多的在 12 点方向），未进 Top3 的分区排在后面
  const sectionOrder: string[] = [];
  for (const item of aggregate.topSections) sectionOrder.push(item.section);
  for (const star of aggregate.stars) {
    if (!sectionOrder.includes(star.section)) sectionOrder.push(star.section);
  }

  const bySection = new Map<string, FootprintStar[]>();
  for (const star of aggregate.stars) {
    const list = bySection.get(star.section);
    if (list) list.push(star);
    else bySection.set(star.section, [star]);
  }

  const galaxies: LayoutGalaxy[] = [];
  const allStars: LayoutStar[] = [];

  sectionOrder.forEach((section, galaxyIndex) => {
    const members = bySection.get(section) ?? [];
    const count = sectionOrder.length;
    // 单个星系放正中：四周留空但没有第二个星系时，偏移只会让画面偏
    const angle = count <= 1 ? 0 : -Math.PI / 2 + (galaxyIndex * Math.PI * 2) / count;
    const ring = count <= 1 ? 0 : GALAXY_RING_RADIUS;
    const gx = Math.cos(angle) * ring;
    const gz = Math.sin(angle) * ring;

    const stars: LayoutStar[] = members.map((star, starIndex) => {
      const timeline = timeOfDayRatio(star.startTs, dayStart);
      const orbit = ORBIT_INNER + (ORBIT_OUTER - ORBIT_INNER) * timeline;
      // 每个星系的起始角错开，避免所有星系的第一颗星都朝同一方向
      const starAngle = galaxyIndex * 0.7 + starIndex * GOLDEN_ANGLE;
      const layoutStar: LayoutStar = {
        contentId: star.contentId,
        title: star.title,
        section: star.section,
        dwellMs: star.dwellMs,
        progress: star.progress,
        startTs: star.startTs,
        x: gx + Math.cos(starAngle) * orbit,
        z: gz + Math.sin(starAngle) * orbit,
        orbit,
        radius: starRadius(star.dwellMs, maxDwellMs),
        brightness: 0.3 + 0.7 * Math.min(1, Math.max(0, star.progress)),
        timeline,
        palette: galaxyIndex,
      };
      return layoutStar;
    });

    stars.sort((a, b) => b.dwellMs - a.dwellMs);
    allStars.push(...stars);
    galaxies.push({
      section,
      x: gx,
      z: gz,
      dwellMs: stars.reduce((sum, star) => sum + star.dwellMs, 0),
      stars,
      palette: galaxyIndex,
    });
  });

  const extent = galaxies.reduce((max, galaxy) => {
    const farthest = galaxy.stars.reduce((inner, star) => Math.max(inner, Math.hypot(star.x, star.z) + star.radius), 0);
    return Math.max(max, Math.hypot(galaxy.x, galaxy.z) + innerFloor(galaxy), farthest);
  }, 0);

  return { date: aggregate.date, galaxies, stars: allStars, extent, maxDwellMs, empty: false };
}

/** 星系没有星球时也要留出标签位置，否则 extent 会偏小、相机贴太近 */
function innerFloor(galaxy: LayoutGalaxy): number {
  return galaxy.stars.length === 0 ? 10 : ORBIT_OUTER;
}

/** 拾取容差：星球越小越难点中，按屏幕像素给一个稳定下限（2D 用；3D 靠 raycaster） */
export function hitTest(
  layout: SceneLayout,
  point: { x: number; z: number },
  tolerance: number,
): LayoutStar | null {
  let best: LayoutStar | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const star of layout.stars) {
    const distance = Math.hypot(star.x - point.x, star.z - point.z);
    if (distance <= star.radius + tolerance && distance < bestDistance) {
      best = star;
      bestDistance = distance;
    }
  }
  return best;
}
