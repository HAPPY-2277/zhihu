import type { FootprintDay, FootprintDayKey, FootprintSession } from './types';

/**
 * 足迹聚合的纯函数层（plan §2.4 / T4-3）。
 * 不碰 DOM、不读时钟、不随机：日期与「现在」都由调用方传入，便于单测与跨时区复现。
 */

export const FOOTPRINT_PREFIX = 'footprints:';
/** 超过这个天数的 key 在扩展启动时清理（plan §0.7） */
export const FOOTPRINT_TTL_DAYS = 14;
/** 单日会话上限，防止存储无界增长（E10：日增 <200KB） */
export const MAX_DAY_SESSIONS = 60;
/** 完成度分档：≥0.9 读完、≥0.5 半读，其余算浅尝 */
export const FINISHED_PROGRESS = 0.9;
export const SKIMMED_PROGRESS = 0.5;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 本地时区的 YYYY-MM-DD；跨时区按用户当地时间归档，符合「今日足迹」的直觉 */
export function dayKeyOf(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function footprintKeyOf(ts: number): FootprintDayKey {
  return `${FOOTPRINT_PREFIX}${dayKeyOf(ts)}`;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isFootprintKey(key: string): key is FootprintDayKey {
  return key.startsWith(FOOTPRINT_PREFIX) && DATE_RE.test(key.slice(FOOTPRINT_PREFIX.length));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseSession(raw: unknown): FootprintSession | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const v = raw as Record<string, unknown>;
  if (typeof v.contentId !== 'string' || v.contentId === '') return null;
  if (typeof v.title !== 'string') return null;
  if (typeof v.section !== 'string') return null;
  if (!isFiniteNumber(v.startTs) || !isFiniteNumber(v.endTs) || v.endTs < v.startTs) return null;
  if (!isFiniteNumber(v.maxProgress) || v.maxProgress < 0 || v.maxProgress > 1) return null;
  if (!isFiniteNumber(v.dwellMs) || v.dwellMs < 0) return null;
  if (!isFiniteNumber(v.paragraphsRead) || v.paragraphsRead < 0) return null;
  return {
    contentId: v.contentId,
    title: v.title,
    section: v.section,
    startTs: v.startTs,
    endTs: v.endTs,
    maxProgress: v.maxProgress,
    dwellMs: v.dwellMs,
    paragraphsRead: v.paragraphsRead,
  };
}

/** 存储值坏了就当空日，不让一条脏数据毁掉整页足迹 */
export function parseFootprintDay(raw: unknown, date: string): FootprintDay {
  if (typeof raw !== 'object' || raw === null) return { date, sessions: [] };
  const sessions = Array.isArray((raw as { sessions?: unknown }).sessions)
    ? ((raw as { sessions: unknown[] }).sessions.map(parseSession).filter(Boolean) as FootprintSession[])
    : [];
  return { date, sessions };
}

/**
 * 同一天同一篇文章只留一条：多次进入把停留时间累加、进度取最大。
 * 不合并的话，来回跳几次就会把同一颗星球画出十几颗，视觉与统计都失真。
 */
export function mergeSession(day: FootprintDay, session: FootprintSession): FootprintDay {
  const index = day.sessions.findIndex((item) => item.contentId === session.contentId);
  if (index < 0) {
    const sessions = [...day.sessions, session].slice(-MAX_DAY_SESSIONS);
    return { ...day, sessions };
  }
  const prev = day.sessions[index];
  if (!prev) return day;
  const merged: FootprintSession = {
    contentId: prev.contentId,
    title: session.title || prev.title,
    section: session.section || prev.section,
    startTs: Math.min(prev.startTs, session.startTs),
    endTs: Math.max(prev.endTs, session.endTs),
    maxProgress: Math.max(prev.maxProgress, session.maxProgress),
    dwellMs: prev.dwellMs + session.dwellMs,
    paragraphsRead: Math.max(prev.paragraphsRead, session.paragraphsRead),
  };
  const sessions = [...day.sessions];
  sessions[index] = merged;
  return { ...day, sessions };
}

export interface SectionDwell {
  section: string;
  dwellMs: number;
  sessions: number;
}

/** 渲染层直接消费的星球；半径 ∝ dwellMs、亮度 ∝ progress（plan §2.4 视觉映射） */
export interface FootprintStar {
  contentId: string;
  title: string;
  section: string;
  dwellMs: number;
  progress: number;
  /** 当日首次进入的时间戳；轨道半径按它在一天里的位置算（「轨道 = 当日时间轴」） */
  startTs: number;
}

/** 阅读节奏：按「每分钟读几段」粗分三档，用于日画像里的一句话判断 */
export type RhythmBand = 'immersive' | 'steady' | 'skimming';

/** 段/分钟的下界：低于 2 段/分算沉浸，高于 6 段/分算速览 */
export const RHYTHM_IMMERSIVE_MAX = 2;
export const RHYTHM_STEADY_MAX = 6;

/**
 * 节奏只做粗分：段落长度差异大，精确到字/分需要正文字数，而正文不落盘（X14）。
 * 三档足够回答「今天是细读还是扫读」，不拿它当准确指标对外宣称。
 */
export function rhythmOf(session: FootprintSession): RhythmBand {
  if (session.dwellMs <= 0) return 'immersive';
  const perMinute = session.paragraphsRead / (session.dwellMs / 60_000);
  if (perMinute < RHYTHM_IMMERSIVE_MAX) return 'immersive';
  if (perMinute <= RHYTHM_STEADY_MAX) return 'steady';
  return 'skimming';
}

export interface RhythmDistribution {
  immersive: number;
  steady: number;
  skimming: number;
}

export interface DayAggregate {
  date: string;
  sessionCount: number;
  totalDwellMs: number;
  /** 完读率：所有会话 maxProgress 的均值（0..1） */
  avgProgress: number;
  /** 平均阅读速度（段/分钟），空日为 0；只用于节奏描述，不对外当准确指标 */
  avgParagraphsPerMin: number;
  /** 停留时长 Top3 分区，不足 3 个就有几个 */
  topSections: SectionDwell[];
  /** 停留最久的那篇，空日时为 null */
  longest: FootprintStar | null;
  stars: FootprintStar[];
  completion: { finished: number; skimmed: number; abandoned: number };
  /** 阅读节奏分布（按篇数计），三项之和等于 sessionCount */
  rhythm: RhythmDistribution;
}

export function aggregateDay(day: FootprintDay): DayAggregate {
  const sessions = day.sessions;
  const totalDwellMs = sessions.reduce((sum, item) => sum + item.dwellMs, 0);
  const progressSum = sessions.reduce((sum, item) => sum + item.maxProgress, 0);

  const bySection = new Map<string, SectionDwell>();
  for (const item of sessions) {
    const prev = bySection.get(item.section);
    if (prev) {
      prev.dwellMs += item.dwellMs;
      prev.sessions += 1;
    } else {
      bySection.set(item.section, { section: item.section, dwellMs: item.dwellMs, sessions: 1 });
    }
  }
  const topSections = [...bySection.values()]
    .sort((a, b) => b.dwellMs - a.dwellMs || a.section.localeCompare(b.section))
    .slice(0, 3);

  const stars: FootprintStar[] = sessions
    .map((item) => ({
      contentId: item.contentId,
      title: item.title,
      section: item.section,
      dwellMs: item.dwellMs,
      progress: item.maxProgress,
      startTs: item.startTs,
    }))
    .sort((a, b) => b.dwellMs - a.dwellMs);

  let finished = 0;
  let skimmed = 0;
  let abandoned = 0;
  for (const item of sessions) {
    if (item.maxProgress >= FINISHED_PROGRESS) finished += 1;
    else if (item.maxProgress >= SKIMMED_PROGRESS) skimmed += 1;
    else abandoned += 1;
  }

  const rhythm: RhythmDistribution = { immersive: 0, steady: 0, skimming: 0 };
  for (const item of sessions) rhythm[rhythmOf(item)] += 1;

  const paragraphsRead = sessions.reduce((sum, item) => sum + item.paragraphsRead, 0);
  const avgParagraphsPerMin = totalDwellMs <= 0 ? 0 : paragraphsRead / (totalDwellMs / 60_000);

  return {
    date: day.date,
    sessionCount: sessions.length,
    totalDwellMs,
    avgProgress: sessions.length === 0 ? 0 : progressSum / sessions.length,
    avgParagraphsPerMin,
    topSections,
    longest: stars[0] ?? null,
    stars,
    completion: { finished, skimmed, abandoned },
    rhythm,
  };
}

export interface WeekDayPoint {
  date: string;
  dwellMs: number;
  sessions: number;
  articles: number;
}

export interface WeekAggregate {
  /** 按日期升序；缺数据的日子补 0，趋势线不断档 */
  days: WeekDayPoint[];
  sections: SectionDwell[];
  totals: { dwellMs: number; sessions: number; articles: number; avgProgress: number };
}

/**
 * 7 日趋势（T4-3 的跨日视图）。缺日补零而不是跳过：
 * 跳过会让「昨天没读」在折线上消失，看起来像读满了一周。
 */
export function aggregateWeek(days: readonly FootprintDay[], now: number, spanDays = 7): WeekAggregate {
  const end = new Date(now);
  end.setHours(0, 0, 0, 0);
  const wanted: string[] = [];
  for (let i = spanDays - 1; i >= 0; i -= 1) {
    const d = new Date(end);
    d.setDate(d.getDate() - i);
    wanted.push(dayKeyOf(d.getTime()));
  }

  const byDate = new Map(days.map((day) => [day.date, day]));
  const points: WeekDayPoint[] = [];
  const sections = new Map<string, SectionDwell>();
  let totalDwellMs = 0;
  let totalSessions = 0;
  let progressSum = 0;

  for (const date of wanted) {
    const day = byDate.get(date);
    const list = day?.sessions ?? [];
    const dwellMs = list.reduce((sum, item) => sum + item.dwellMs, 0);
    points.push({ date, dwellMs, sessions: list.length, articles: list.length });
    totalDwellMs += dwellMs;
    totalSessions += list.length;
    for (const item of list) {
      progressSum += item.maxProgress;
      const prev = sections.get(item.section);
      if (prev) {
        prev.dwellMs += item.dwellMs;
        prev.sessions += 1;
      } else {
        sections.set(item.section, { section: item.section, dwellMs: item.dwellMs, sessions: 1 });
      }
    }
  }

  return {
    days: points,
    sections: [...sections.values()].sort(
      (a, b) => b.dwellMs - a.dwellMs || a.section.localeCompare(b.section),
    ),
    totals: {
      dwellMs: totalDwellMs,
      sessions: totalSessions,
      articles: totalSessions,
      avgProgress: totalSessions === 0 ? 0 : progressSum / totalSessions,
    },
  };
}

/** 找出启动时要删的 key：早于 ttl 天前（按本地日切，不比毫秒） */
export function pruneFootprintKeys(keys: readonly string[], now: number, ttlDays = FOOTPRINT_TTL_DAYS): FootprintDayKey[] {
  const cutoff = new Date(now);
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - (ttlDays - 1));
  const cutoffKey = dayKeyOf(cutoff.getTime());
  return keys.filter(isFootprintKey).filter((key) => key.slice(FOOTPRINT_PREFIX.length) < cutoffKey);
}

/** 空日也返回可读引导所需的全部字段，避免「0 篇却画出星系」（验收 4-6） */
export function isEmptyAggregate(aggregate: DayAggregate): boolean {
  return aggregate.sessionCount === 0 || aggregate.totalDwellMs === 0;
}
