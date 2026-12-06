/**
 * 离开守护小窗的「后文总结」预生成（2026-12-07 增量需求）。
 *
 * 为什么预生成：小窗是在读者已经切走的那一刻弹出来的，直答单次 2–3s，
 * 临场生成等于让人盯着空白等。改成阅读过程中按进度桶提前算好（桶口径与引子缓存一致，
 * 都是 floor(p*10)），离开时直接取，开窗 0ms 就有文案。
 *
 * 额度纪律：直答连续约 8 次会 429，所以一篇最多真调 PREWARM_MAX_PER_PAGE 次；
 * 命中引子缓存的桶由 pipeline 内部消化、不重复消耗；quota 失败后本篇直接停，
 * 不许把演示额度烧在重试上。
 *
 * 纯函数层：无 DOM、无时钟、无随机，可离线单测。
 */
import { bucketOf } from './hook';

/** 早于 5% 还没读进去，晚了是收尾；两头都不值得预热 */
export const PREWARM_MIN_PROGRESS = 0.05;
export const PREWARM_MAX_PROGRESS = 0.95;
/** 一篇最多 6 次真调：给第一层引子与失败重试留余量（直答 8 次即限流） */
export const PREWARM_MAX_PER_PAGE = 6;

export interface GuardSummary {
  text: string;
  /** 与 Hook 同口径：llm 才是模型产出，其余必须被一眼认出（R06） */
  source: 'llm' | 'template' | 'fallback';
  bucket: number;
}

export interface GuardSummaryCache {
  /** 当前进度对应桶的总结；越界或没预热到返回 null，调用方据此退回「只显示原句」 */
  get(progress: number): GuardSummary | null;
  /** 这个桶要不要现在预热：区间内、没做过、没在跑、次数没用完 */
  needs(progress: number): boolean;
  /** 标记该桶开始预热并占一次额度；返回桶号 */
  begin(progress: number): number;
  /** 预热结束（成功或失败都写回，避免同一桶反复打模型） */
  settle(bucket: number, summary: GuardSummary | null): void;
  /** 额度被打穿：本篇停止预热，小窗继续只给原句 */
  stop(): void;
  readonly stats: { calls: number; stopped: boolean };
}

/** 桶口径与引子缓存保持一致，否则同一进度会在两个 key 下各调一次模型 */
export function summaryBucketOf(progress: number): number {
  return bucketOf(progress);
}

/** R06：非模型产出必须一眼能认出来，与桌宠气泡用同一套标注 */
export function labelGuardSummary(summary: GuardSummary): string {
  return summary.source === 'llm' ? summary.text : `［演示］${summary.text}`;
}

export function createGuardSummaryCache(): GuardSummaryCache {
  const done = new Map<number, GuardSummary | null>();
  const pending = new Set<number>();
  let calls = 0;
  let stopped = false;

  function inRange(progress: number): boolean {
    return Number.isFinite(progress) && progress >= PREWARM_MIN_PROGRESS && progress <= PREWARM_MAX_PROGRESS;
  }

  return {
    get(progress) {
      if (!inRange(progress)) return null;
      return done.get(summaryBucketOf(progress)) ?? null;
    },
    needs(progress) {
      if (stopped || calls >= PREWARM_MAX_PER_PAGE || !inRange(progress)) return false;
      const bucket = summaryBucketOf(progress);
      return !done.has(bucket) && !pending.has(bucket);
    },
    begin(progress) {
      const bucket = summaryBucketOf(progress);
      pending.add(bucket);
      calls += 1;
      return bucket;
    },
    settle(bucket, summary) {
      pending.delete(bucket);
      done.set(bucket, summary);
    },
    stop() {
      stopped = true;
    },
    get stats() {
      return { calls, stopped };
    },
  };
}
