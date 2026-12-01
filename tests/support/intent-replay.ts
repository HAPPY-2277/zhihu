/**
 * 构造序列的离线回放。线上 tick 是 500ms，回放用 100ms 更细，避免「刚好跨过 2s 门槛」被步长吃掉。
 * 只在测试里用，不进产物（AGENTS.md §4 产物体积）。
 */
import { createIntentTracker, type IntentDecision } from '../../src/content/intent';
import type { IntentSequence } from '../fixtures/intent-sequences';

export const REPLAY_STEP_MS = 100;
/** 序列末尾多跑 6s：让跨窗口的持续信号（hidden/blur）有机会到点并被判定 */
const REPLAY_TAIL_MS = 6_000;

export interface ReplayResult {
  /** 每次触发的时刻（事件时间轴上的 ms） */
  triggerTs: number[];
  /** 全程最高分，用于核对「分数到了但被硬约束拦下」 */
  maxScore: number;
  /** 最高分时的信号组合 */
  peakSignals: string[];
}

export function replaySequence(sequence: IntentSequence): ReplayResult {
  const tracker = createIntentTracker();
  const events = [...sequence.events].sort((a, b) => a.ts - b.ts);
  const lastTs = events.at(-1)?.ts ?? 0;

  let next = 0;
  let maxScore = 0;
  let peakSignals: string[] = [];
  const triggerTs: number[] = [];

  const record = (decision: IntentDecision, at: number): void => {
    if (decision.score > maxScore) {
      maxScore = decision.score;
      peakSignals = [...decision.signals];
    }
    if (decision.triggered) triggerTs.push(at);
  };

  for (let t = 0; t <= lastTs + REPLAY_TAIL_MS; t += REPLAY_STEP_MS) {
    while (next < events.length) {
      const event = events[next];
      if (!event || event.ts > t) break;
      record(tracker.observe(event), event.ts);
      next += 1;
    }
    record(tracker.tick(t), t);
  }

  return { triggerTs, maxScore, peakSignals };
}
