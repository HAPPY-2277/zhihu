/**
 * 意图检测的 DOM 适配层（T3-3 接线）。
 *
 * 为什么单独一层：`intent.ts` 是纯打分函数（时间、事件都由外部给），这一层只负责
 * 「把浏览器事件归一化成 intent 事件」，好让打分层能被回放、也能被换成别的来源。
 *
 * 两条性能纪律（E01）：滚动回调只读 `scrollY`，文档高度由 ResizeObserver 缓存；
 * 每帧最多算一次，用 rAF 合帧。
 */
import { BOTTOM_PROGRESS, createIntentTracker, pointerSpeed, type IntentDecision } from './intent';

/** 停滞判定下限（plan §2.2 表：12–15s 且未到底） */
export const STALL_MIN_MS = 12_000;
/** tick 节拍：让「hidden ≥2s / blur ≥5s」这类持续型信号有机会到点 */
export const INTENT_TICK_MS = 1_000;

export interface AttachIntentOptions {
  win: Window;
  doc: Document;
  /** 与页面实例共用：abort 时所有监听与定时器一起撤（E04） */
  signal: AbortSignal;
  /** 判定触发时回调；调用方负责「同一时刻只跑一条流水线」 */
  onTrigger: () => void;
  now?: () => number;
}

export function attachIntent(options: AttachIntentOptions): void {
  const { win, doc, signal, onTrigger } = options;
  const now = options.now ?? (() => Date.now());
  const tracker = createIntentTracker();

  let pointer = { x: 0, y: 0, ts: 0 };
  let lastGrowthAt = now();
  let lastRaw = 0;
  let stalled = false;
  let docHeight = 0;
  let viewportHeight = 0;
  let frame = 0;
  let disposed = false;

  function measure(): void {
    const root = doc.scrollingElement ?? doc.documentElement;
    docHeight = root ? root.scrollHeight : 0;
    viewportHeight = win.innerHeight;
  }

  /** 原始滚动位置（不是 reader 的单调 progress）：回退信号只有看真实位置才看得见 */
  function rawProgress(): number {
    const scrollable = docHeight - viewportHeight;
    if (scrollable <= 0) return 0;
    const value = win.scrollY / scrollable;
    return Math.min(1, Math.max(0, value));
  }

  function fire(decision: IntentDecision): void {
    if (decision.triggered) onTrigger();
  }

  function onScroll(): void {
    if (frame !== 0) return;
    frame = win.requestAnimationFrame(() => {
      frame = 0;
      if (disposed) return;
      const raw = rawProgress();
      if (raw > lastRaw + 0.001) {
        lastRaw = raw;
        lastGrowthAt = now();
        stalled = false;
      }
      fire(tracker.observe({ kind: 'progress', ts: now(), progress: raw }));
    });
  }

  function onVisibility(): void {
    fire(tracker.observe({ kind: 'visibility', ts: now(), state: doc.visibilityState === 'hidden' ? 'hidden' : 'visible' }));
  }

  function onFocus(): void {
    fire(tracker.observe({ kind: 'focus', ts: now(), state: 'focus' }));
  }

  function onBlur(): void {
    fire(tracker.observe({ kind: 'focus', ts: now(), state: 'blur' }));
  }

  function onMove(event: MouseEvent): void {
    pointer = { x: event.clientX, y: event.clientY, ts: now() };
  }

  function onOut(event: MouseEvent): void {
    // relatedTarget 非空说明只是移到了页内另一个元素，不算离开
    if (event.relatedTarget !== null) return;
    const at = now();
    const speed = pointer.ts > 0 ? pointerSpeed(pointer, { x: event.clientX, y: event.clientY, ts: at }) : 0;
    fire(tracker.observe({ kind: 'mouseout', ts: at, y: event.clientY, speed }));
  }

  measure();
  const observer = typeof ResizeObserver === 'function' && doc.documentElement ? new ResizeObserver(() => measure()) : null;
  observer?.observe(doc.documentElement);

  win.addEventListener('scroll', onScroll, { passive: true, signal });
  win.addEventListener('blur', onBlur, { signal });
  win.addEventListener('focus', onFocus, { signal });
  doc.addEventListener('visibilitychange', onVisibility, { signal });
  doc.addEventListener('mousemove', onMove, { passive: true, signal });
  doc.addEventListener('mouseout', onOut, { signal });

  const timer = win.setInterval(() => {
    if (disposed) return;
    const at = now();
    const raw = rawProgress();
    // 停滞：一次停驻只报一次，恢复滚动后才重新武装（否则每 12s 加一次 0.2）
    if (!stalled && raw < BOTTOM_PROGRESS && at - lastGrowthAt >= STALL_MIN_MS) {
      stalled = true;
      fire(tracker.observe({ kind: 'stall', ts: at, atBottom: false }));
      return;
    }
    fire(tracker.tick(at));
  }, INTENT_TICK_MS);

  signal.addEventListener(
    'abort',
    () => {
      disposed = true;
      win.clearInterval(timer);
      if (frame !== 0) win.cancelAnimationFrame(frame);
      observer?.disconnect();
    },
    { once: true },
  );
}
