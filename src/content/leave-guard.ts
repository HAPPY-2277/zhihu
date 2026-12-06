/**
 * 离开守护的「要不要弹」判定（2026-12-03 增量需求）。
 *
 * 这是打断读者的动作，所以规则要比引子更克制：R02 的精神（单篇 ≤2 次、冷却、可一键关闭）
 * 在这里同样适用，另外加一条「忍痛离开就不再来」——读者已经明确表态，再弹就是骚扰。
 *
 * 纯函数：时间由调用方给，便于单测与回放。DOM 监听在 leave-watch.ts，开窗在 background。
 */
import type { GuardOpenResponse } from '../shared/messages';

/** 同一篇最多弹两次：第 1 次是提醒，第 2 次是挽留，第 3 次就是烦人 */
export const GUARD_MAX_PER_ARTICLE = 2;
/** 两次之间至少隔 90s，避免来回切窗口被连续狙击 */
export const GUARD_COOLDOWN_MS = 90_000;
/** 开头 5% 还没读进去，拦下来没有意义 */
export const GUARD_MIN_PROGRESS = 0.05;
/** 95% 之后是收尾，放人走 */
export const GUARD_MAX_PROGRESS = 0.95;

export interface GuardState {
  /** 本页已经弹过几次 */
  shown: number;
  /** 读者点过「忍痛离开」 */
  gaveUp: boolean;
  /** 上次弹出的时刻，0 表示从未弹过 */
  lastShownAt: number;
}

export type GuardBlockReason = 'gave-up' | 'capped' | 'cooling' | 'progress';
export type GuardDecision = { show: true } | { show: false; reason: GuardBlockReason };

export function decideGuard(input: { now: number; progress: number; state: GuardState }): GuardDecision {
  const { now, progress, state } = input;
  if (state.gaveUp) return { show: false, reason: 'gave-up' };
  if (state.shown >= GUARD_MAX_PER_ARTICLE) return { show: false, reason: 'capped' };
  if (now - state.lastShownAt < GUARD_COOLDOWN_MS) return { show: false, reason: 'cooling' };
  const inRange = Number.isFinite(progress) && progress >= GUARD_MIN_PROGRESS && progress <= GUARD_MAX_PROGRESS;
  if (!inRange) return { show: false, reason: 'progress' };
  return { show: true };
}

/** background 的响应只用来决定「算不算弹过一次」，字段不合法一律当失败 */
export function isGuardOpenResponse(value: unknown): value is GuardOpenResponse {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { ok?: unknown; windowId?: unknown; reason?: unknown };
  if (candidate.ok === true) return typeof candidate.windowId === 'number';
  return candidate.ok === false && typeof candidate.reason === 'string';
}
