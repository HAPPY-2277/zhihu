/**
 * 离开检测（2026-12-03 增量需求）：读者点别的窗口 / 切标签页时，延时判定一次。
 *
 * 两个信号都要：切标签页只有 visibilitychange（页面没失焦），点别的应用窗口只有 blur
 * （标签页仍是 visible）。两者都走同一条「延时 0.9s 再看一眼」的判定，避免 Alt+Tab 一闪而过也弹窗。
 *
 * 只读 document.visibilityState 与 document.hasFocus()，不读布局（E01）。
 */
export const LEAVE_DELAY_MS = 900;

export interface LeaveWatchOptions {
  win: Window;
  doc: Document;
  /** 与页面实例共用，abort 时定时器与监听一起撤（E04） */
  signal: AbortSignal;
  /** 确实离开了（延时到点仍不在页面）时回调；一次离开只回调一次 */
  onLeave: () => void;
  /** 人回来了；仅在上次真的触发过之后回调 */
  onReturn?: () => void;
  /**
   * 这次失焦要不要进判定。用来排掉「自己家的调试面板」造成的失焦——
   * 它的回执只有轮询消息，没有别的信号能把「面板」和「真的走了」分开。
   */
  shouldArm?: () => boolean;
  delayMs?: number;
}

export function attachLeaveWatch(options: LeaveWatchOptions): void {
  const { win, doc, signal, onLeave, onReturn, shouldArm } = options;
  const delayMs = options.delayMs ?? LEAVE_DELAY_MS;

  let timer = 0;
  /** 本次离开是否已经回调过：回到页面之前不再重复判定 */
  let fired = false;

  const isAway = (): boolean => doc.visibilityState === 'hidden' || !doc.hasFocus();

  const disarm = (): void => {
    if (timer) {
      win.clearTimeout(timer);
      timer = 0;
    }
  };

  const arm = (): void => {
    if (timer || fired) return;
    if (shouldArm && !shouldArm()) return;
    timer = win.setTimeout(() => {
      timer = 0;
      // 定时器到点前已经回来（或一直有焦点）就不打扰
      if (!isAway()) return;
      fired = true;
      onLeave();
    }, delayMs);
  };

  const onBack = (): void => {
    disarm();
    if (!fired) return;
    fired = false;
    onReturn?.();
  };

  win.addEventListener('blur', arm, { signal });
  win.addEventListener('focus', onBack, { signal });
  doc.addEventListener(
    'visibilitychange',
    () => {
      if (doc.visibilityState === 'hidden') arm();
      else onBack();
    },
    { signal },
  );

  signal.addEventListener('abort', disarm, { once: true });
}
