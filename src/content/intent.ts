/**
 * 离开意图检测（plan §2.2 / T3-1，验收 3-1、3-2）。
 *
 * 本文件只有「事件流 → 分数」的纯计算：不监听 DOM、不读时钟、不写 storage。
 * 时间一律由事件与 tick 传入，才能用构造序列离线回放——3-1 的判定方法就是回放，不是上线看感觉。
 * DOM 事件绑定随 T3-3 一起接进 index.ts；此处只定义归一化后的事件形状。
 *
 * 两个容易写错的点，先写在这儿：
 * 1) 单信号最高 0.35 < 阈值 0.6，所以「用户走了一次」本身不触发，必须组合。这是规格的克制，
 *    不是 bug；回放里若哪条只靠单信号就触发，说明去重或打分写错了。
 * 2) 5s 窗口内同一信号只计一次。否则停在底部会每个滚动事件都加 0.25，三下就假触发。
 */

/** 六个信号，逐字对应 plan §2.2 表 */
export type IntentSignal = 'hidden' | 'mouseout' | 'stall' | 'rewind' | 'bottom' | 'blur';

/**
 * 归一化事件。归一化在 DOM 适配器里完成（比如 mouseout 的 relatedTarget===null、上甩速度），
 * 这里只吃已经判好的量，保证回放与线上走同一套打分。
 */
export type IntentEvent =
  /** visibilitychange；state 为 document.visibilityState */
  | { kind: 'visibility'; ts: number; state: 'hidden' | 'visible' }
  /** mouseout 且 relatedTarget === null；y 为事件 clientY，speed 为离开前最后一段指针速度 px/s */
  | { kind: 'mouseout'; ts: number; y: number; speed: number }
  /** 原始滚动进度（非 reader 的单调 progress：回退要用真实位置才看得见） */
  | { kind: 'progress'; ts: number; progress: number }
  /** window blur/focus；切 DevTools 也走这条，所以门槛设 5s */
  | { kind: 'focus'; ts: number; state: 'blur' | 'focus' }
  /** 停滞已达 12–15s 判定线（由 reader 的 stagnantMs 供给） */
  | { kind: 'stall'; ts: number; atBottom: boolean };

export const INTENT_THRESHOLD = 0.6;
/** 信号累积窗口（plan §2.2） */
export const INTENT_WINDOW_MS = 5_000;
/** 触发后的冷却（plan §2.2） */
export const INTENT_COOLDOWN_MS = 30_000;
/** hidden 持续超过该值才算离开（plan §2.2 表） */
export const HIDDEN_MIN_MS = 2_000;
/** blur 需持续超过该值；切 DevTools 是最大误报源，门槛比 hidden 高 */
export const BLUR_MIN_MS = 5_000;
/** mouseout 判定：y 贴顶栏 且 上甩速度够快 */
export const EXIT_TOP_Y = 2;
export const EXIT_SPEED_PX_PER_S = 800;
/** 滚动进度到底 */
export const BOTTOM_PROGRESS = 0.98;
/** 快速回退：3s 内从 >0.5 掉到 <0.05 */
export const REWIND_FROM_PROGRESS = 0.5;
export const REWIND_TO_PROGRESS = 0.05;
export const REWIND_WINDOW_MS = 3_000;

/** double 累加 0.35+0.25 未必正好等于 0.6，比较时留容差 */
const EPS = 1e-9;

/** 权重表逐字对应 plan §2.2；改权重必须同时改文档，否则回放数字失去意义 */
export const SIGNAL_WEIGHTS: Readonly<Record<IntentSignal, number>> = {
  mouseout: 0.35,
  hidden: 0.3,
  rewind: 0.3,
  bottom: 0.25,
  stall: 0.2,
  blur: 0.15,
};

/**
 * 硬信号。plan §2.2 的额外硬约束：得分达标但不含任何硬信号时 MUST NOT 触发（验收 3-2）。
 * 含义是「必须有人真的离开了（切后台 / 甩鼠标出窗口）」，纯软信号（停滞、到底、回退、失焦）
 * 再多也只说明读得慢，不能据此打断读者。
 */
const HARD_SIGNALS: ReadonlySet<IntentSignal> = new Set<IntentSignal>(['hidden', 'mouseout']);

export interface IntentDecision {
  /** 当前 5s 窗口内的加权得分（两位小数，便于日志与回放核对） */
  score: number;
  /** 窗口内命中的信号，按发生顺序 */
  signals: IntentSignal[];
  /** 是否含硬信号 */
  hard: boolean;
  /** 本次判定是否应当触发气泡 */
  triggered: boolean;
  /** 最近一次触发的时刻；null 表示从未触发 */
  firedAt: number | null;
}

export interface IntentTracker {
  /** 送入一个归一化事件，立即返回判定 */
  observe(event: IntentEvent): IntentDecision;
  /** 定时推进：让「持续 N 秒」类信号（hidden/blur）有机会到点 */
  tick(now: number): IntentDecision;
  /** 只读当前判定，不改变状态 */
  evaluate(now: number): IntentDecision;
  reset(): void;
}

interface Hit {
  ts: number;
  signal: IntentSignal;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function createIntentTracker(): IntentTracker {
  let hits: Hit[] = [];
  let hiddenSince: number | null = null;
  let hiddenCounted = false;
  let blurSince: number | null = null;
  let blurCounted = false;
  /** 最近一次进度 >0.5 的时刻，用于判定「3s 内快速回退」 */
  let highProgressAt: number | null = null;
  let firedAt: number | null = null;

  function prune(now: number): void {
    const cutoff = now - INTENT_WINDOW_MS;
    if (hits.length > 0) hits = hits.filter((hit) => hit.ts > cutoff);
  }

  function push(now: number, ts: number, signal: IntentSignal): void {
    prune(now);
    // 同信号窗口内只记一次：底部持续滚动、反复 mouseout 抖动都不能堆分数
    if (hits.some((hit) => hit.signal === signal)) return;
    hits.push({ ts, signal });
  }

  function applyDurations(now: number): void {
    if (hiddenSince !== null && !hiddenCounted && now - hiddenSince >= HIDDEN_MIN_MS) {
      hiddenCounted = true;
      push(now, hiddenSince + HIDDEN_MIN_MS, 'hidden');
    }
    // blur 只在「没切后台」时算：切过标签页说明人走了，blur 是同一件事的重复计分
    if (hiddenSince === null && blurSince !== null && !blurCounted && now - blurSince >= BLUR_MIN_MS) {
      blurCounted = true;
      push(now, blurSince + BLUR_MIN_MS, 'blur');
    }
  }

  function decide(now: number): IntentDecision {
    prune(now);
    const signals = hits.map((hit) => hit.signal);
    const score = round2(signals.reduce((sum, signal) => sum + SIGNAL_WEIGHTS[signal], 0));
    const hard = signals.some((signal) => HARD_SIGNALS.has(signal));
    const cooling = firedAt !== null && now - firedAt < INTENT_COOLDOWN_MS;
    const triggered = !cooling && hard && score + EPS >= INTENT_THRESHOLD;
    // 触发即清空窗口：否则冷却期的残余信号会在冷却结束的瞬间再打一次
    if (triggered) {
      firedAt = now;
      hits = [];
    }
    return { score, signals, hard, triggered, firedAt };
  }

  function observe(event: IntentEvent): IntentDecision {
    const { ts } = event;

    switch (event.kind) {
      case 'visibility':
        if (event.state === 'hidden') {
          hiddenSince = ts;
          hiddenCounted = false;
          blurSince = null;
          blurCounted = false;
        } else {
          hiddenSince = null;
          hiddenCounted = false;
        }
        break;
      case 'focus':
        if (event.state === 'blur') {
          // 已经在后台就别再记 blur，两者是同一件事
          if (hiddenSince === null) {
            blurSince = ts;
            blurCounted = false;
          }
        } else {
          blurSince = null;
          blurCounted = false;
        }
        break;
      case 'mouseout':
        if (event.y <= EXIT_TOP_Y && event.speed > EXIT_SPEED_PX_PER_S) {
          push(ts, ts, 'mouseout');
        }
        break;
      case 'stall':
        if (!event.atBottom) push(ts, ts, 'stall');
        break;
      case 'progress':
        if (event.progress >= BOTTOM_PROGRESS) {
          push(ts, ts, 'bottom');
        } else if (event.progress < REWIND_TO_PROGRESS && highProgressAt !== null) {
          if (ts - highProgressAt <= REWIND_WINDOW_MS) {
            push(ts, ts, 'rewind');
            // 一次回退只算一次，避免停在开头反复触发
            highProgressAt = null;
          }
        }
        if (event.progress > REWIND_FROM_PROGRESS) highProgressAt = ts;
        break;
    }

    return tick(ts);
  }

  function tick(now: number): IntentDecision {
    applyDurations(now);
    return decide(now);
  }

  function reset(): void {
    hits = [];
    hiddenSince = null;
    hiddenCounted = false;
    blurSince = null;
    blurCounted = false;
    highProgressAt = null;
    firedAt = null;
  }

  return {
    observe,
    tick,
    evaluate(now: number): IntentDecision {
      prune(now);
      return decide(now);
    },
    reset,
  };
}

/**
 * 指针速度（px/s），供 DOM 侧在 mouseout 前最后一个 mousemove 处调用。
 * 放在这里而不是适配器里，是因为「上甩」这个判定要能被回放与单测覆盖。
 */
export function pointerSpeed(
  prev: { x: number; y: number; ts: number },
  next: { x: number; y: number; ts: number },
): number {
  const dt = next.ts - prev.ts;
  if (dt <= 0) return 0;
  const dx = next.x - prev.x;
  const dy = next.y - prev.y;
  return Math.round((Math.hypot(dx, dy) / (dt / 1000)) * 10) / 10;
}
