/**
 * T3-9 分寸限流（产品红线 R02 / 验收 3-10）。
 *
 * 三条规则：
 * - 单篇 ≤2 次：按 contentId 计数；第 3 次 MUST 拦在生成之前（省额度，也不打扰）。
 * - 全局 30 分钟冷却：任意一篇展示过引子后，30 分钟内不再出第二条（跨文章、跨标签页）。
 * - 可一键关闭：`settings.petEnabled` 已承担；限流层只管「开着的时候也别太吵」。
 *
 * 纯函数部分与存储分离：判定与计数不碰 chrome API，单测可以任意拨时钟；
 * 存储层只做 `hookLimits` 一个 key 的读写（E10：一个逻辑集合一个 key）。
 */
import { readValue, writeValue, type LocalArea } from '../shared/storage';

export const PER_CONTENT_MAX = 2;
export const GLOBAL_COOLDOWN_MS = 30 * 60 * 1000;
/** 14 天没再出现的文章不再占位；与 §0.7 本地留存口径一致 */
export const LIMIT_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
export const HOOK_LIMITS_KEY = 'hookLimits';

export interface HookLimitRecord {
  count: number;
  lastAt: number;
}

export interface HookLimitState {
  byContent: Record<string, HookLimitRecord>;
  /** 最近一次真正展示引子的时间；0 表示从未展示 */
  lastShownAt: number;
}

export type HookLimitReason = 'ok' | 'per-content' | 'global-cooldown';

export interface HookLimitDecision {
  allowed: boolean;
  reason: HookLimitReason;
  /** 该篇已展示次数，调试与留档用 */
  count: number;
}

export const EMPTY_LIMIT_STATE: HookLimitState = { byContent: {}, lastShownAt: 0 };

export function parseHookLimitState(value: unknown): HookLimitState {
  if (typeof value !== 'object' || value === null) return { ...EMPTY_LIMIT_STATE };
  const record = value as Partial<HookLimitState>;
  const byContent: Record<string, HookLimitRecord> = {};
  if (typeof record.byContent === 'object' && record.byContent !== null) {
    for (const [contentId, raw] of Object.entries(record.byContent)) {
      if (typeof raw !== 'object' || raw === null) continue;
      const item = raw as Partial<HookLimitRecord>;
      if (typeof item.count !== 'number' || !Number.isFinite(item.count)) continue;
      if (typeof item.lastAt !== 'number' || !Number.isFinite(item.lastAt)) continue;
      byContent[contentId] = { count: Math.max(0, Math.floor(item.count)), lastAt: item.lastAt };
    }
  }
  const lastShownAt = typeof record.lastShownAt === 'number' && Number.isFinite(record.lastShownAt) ? record.lastShownAt : 0;
  return { byContent, lastShownAt };
}

/** 丢掉超过保留期的文章计数；lastShownAt 只影响冷却，过期与否由时间差自然决定 */
export function pruneHookLimits(state: HookLimitState, now: number): HookLimitState {
  const byContent: Record<string, HookLimitRecord> = {};
  let changed = false;
  for (const [contentId, record] of Object.entries(state.byContent)) {
    if (now - record.lastAt > LIMIT_RETENTION_MS) {
      changed = true;
      continue;
    }
    byContent[contentId] = record;
  }
  return changed ? { byContent, lastShownAt: state.lastShownAt } : state;
}

export function evaluateHookLimit(state: HookLimitState, contentId: string, now: number): HookLimitDecision {
  const count = state.byContent[contentId]?.count ?? 0;
  if (count >= PER_CONTENT_MAX) return { allowed: false, reason: 'per-content', count };
  if (state.lastShownAt > 0 && now - state.lastShownAt < GLOBAL_COOLDOWN_MS) {
    return { allowed: false, reason: 'global-cooldown', count };
  }
  return { allowed: true, reason: 'ok', count };
}

/** 展示成功后记账；返回新对象，调用方负责落盘 */
export function recordHookShown(state: HookLimitState, contentId: string, now: number): HookLimitState {
  const previous = state.byContent[contentId]?.count ?? 0;
  return {
    byContent: { ...state.byContent, [contentId]: { count: previous + 1, lastAt: now } },
    lastShownAt: now,
  };
}

export interface HookLimitStore {
  load(): Promise<HookLimitState>;
  save(state: HookLimitState): Promise<boolean>;
}

export function createHookLimitStore(area: LocalArea | null, now: () => number = Date.now): HookLimitStore {
  return {
    async load() {
      const stored = await readValue(area, HOOK_LIMITS_KEY);
      const parsed = parseHookLimitState(stored);
      const pruned = pruneHookLimits(parsed, now());
      // 清掉的旧文章顺手写回，避免盘上无限累积
      if (pruned !== parsed) await writeValue(area, HOOK_LIMITS_KEY, pruned);
      return pruned;
    },
    async save(state) {
      return writeValue(area, HOOK_LIMITS_KEY, state);
    },
  };
}
