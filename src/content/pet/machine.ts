// 六态状态机（plan §6 T2-1）。纯函数：状态 + 事件 → 新状态，时间一律由外部传，
// 因此可离线单测、无 Date.now / 无随机（E07、R03）。
import type { AnomalyKind, PetState } from '../../shared/types';

export type { PetState };

export const PET_STATES: readonly PetState[] = ['greet', 'idle', 'wander', 'working', 'sleepy', 'hook'];

export interface PetSnapshot {
  readonly state: PetState;
  /** 进入当前状态的时刻，由调用方时钟提供 */
  readonly since: number;
}

export type PetEvent =
  | { type: 'enter'; now: number }
  | { type: 'tick'; now: number; stalledMs: number; anomaly: AnomalyKind | null; generating: boolean }
  | { type: 'greet-done'; now: number }
  | { type: 'hook-start'; now: number }
  | { type: 'hook-shown'; now: number }
  | { type: 'hook-close'; now: number };

/** 每态最短驻留（E06：六态每态 ≥1.5s，否则 GIF 切一半就没了） */
export const MIN_DWELL_MS = 1500;
/** 首屏打招呼时长（2-2：0.5s 内出现 greet，5s 后自动转 idle） */
export const GREET_DURATION_MS = 5000;
/** 停滞到 wander 的门槛（plan T2-3：8–40s 是"人还在但不读"） */
export const WANDER_AFTER_MS = 8000;
/**
 * 停滞到 sleepy 的门槛。
 * plan §6 T2-3 写的是「>45s」，但验收 2-3 要求「停止滚动 40s 切 sleepy」——两者冲突，
 * 按验收项取 40s（验收是 L0，任务描述是过程说明）。
 */
export const SLEEPY_AFTER_MS = 40000;

export const INITIAL: PetSnapshot = { state: 'idle', since: 0 };

function move(prev: PetSnapshot, next: PetState, now: number): PetSnapshot {
  if (next === prev.state) return prev;
  if (now - prev.since < MIN_DWELL_MS) return prev;
  return { state: next, since: now };
}

export function transition(prev: PetSnapshot, event: PetEvent): PetSnapshot {
  switch (event.type) {
    case 'enter':
      return { state: 'greet', since: event.now };
    case 'greet-done':
      return move(prev, 'idle', event.now);
    case 'hook-start':
      return move(prev, 'working', event.now);
    case 'hook-shown':
      return move(prev, 'hook', event.now);
    case 'hook-close':
      return move(prev, 'idle', event.now);
    case 'tick': {
      // 生成中优先：working 是把等待变成表演，不能被停滞检测抢走
      if (event.generating) return move(prev, 'working', event.now);
      if (prev.state === 'working') return move(prev, 'idle', event.now);
      // 引子挂在气泡上，等 hook-close 再收，避免气泡还在读宠物已经睡了
      if (prev.state === 'hook') return prev;
      if (prev.state === 'greet' && event.now - prev.since >= GREET_DURATION_MS) {
        return move(prev, 'idle', event.now);
      }
      // 只有 fast / revisit 是"人还在乱来"，直接把宠物压睡；
      // slow 不参与触发：它和停滞计时说的是同一件事，而 reader 的 slow 只统计「完全滚出视口的
      // 段落字数」，滚动几屏但段落没整段滚出去时 slow 会一直挂着。实测（2-3）就是它把 sleepy
      // 锁死，恢复滚动 5s 也回不到 idle。停滞交给下面的 stalledMs 判定。
      if (event.anomaly === 'fast' || event.anomaly === 'revisit') {
        return move(prev, 'sleepy', event.now);
      }
      if (event.stalledMs >= SLEEPY_AFTER_MS) return move(prev, 'sleepy', event.now);
      if (event.stalledMs >= WANDER_AFTER_MS) return move(prev, 'wander', event.now);
      // 恢复阅读：wander / sleepy 都回 idle（2-3：2s 内切回，MIN_DWELL 1.5s 可满足）
      if (prev.state === 'wander' || prev.state === 'sleepy') return move(prev, 'idle', event.now);
      return prev;
    }
  }
}

/** 驱动一次 tick：把 reader 快照与停滞时长折成事件，调用方不必自己判分支 */
export function tickEvent(
  now: number,
  snapshot: { anomaly: AnomalyKind | null },
  stalledMs: number,
  generating = false,
): PetEvent {
  return { type: 'tick', now, stalledMs, anomaly: snapshot.anomaly, generating };
}
