import type { FootprintSession } from '../shared/types';

/**
 * 阅读会话采集（T4-1）：只统计「页面可见时的停留」与最大进度，不采正文（X14）。
 * 与 reader 解耦：reader 报进度，这里只做时间累加与收尾，换 2D 渲染也不影响这一段。
 */

/** 低于这个停留时长不记：路过的标签页会把日统计冲淡 */
export const MIN_DWELL_MS = 2_000;

export interface SessionInfo {
  contentId: string;
  title: string;
  section: string;
  paragraphCount: number;
}

export interface SessionTrackerOptions {
  doc?: Document;
  now?: () => number;
  onEnd?: (session: FootprintSession) => void;
}

export interface SessionTrackerHandle {
  start(info: SessionInfo): void;
  update(input: { progress: number; paragraphCount: number }): void;
  /** 中途落一段（pagehide 用）：只报上次之后的增量停留，避免与最终 end 重复计数 */
  checkpoint(): void;
  /** 收尾并回调；多次调用只回调一次 */
  end(): void;
  readonly active: boolean;
}

export function createSessionTracker(options: SessionTrackerOptions = {}): SessionTrackerHandle {
  const doc = options.doc ?? document;
  const now = options.now ?? (() => Date.now());

  let info: SessionInfo | null = null;
  let startTs = 0;
  let lastTick = 0;
  let dwellMs = 0;
  let maxProgress = 0;
  let paragraphsRead = 0;
  /** 已经通过 checkpoint 报过的停留，end 只补差额；否则关页前报一次、收尾再报一次会翻倍 */
  let reportedDwellMs = 0;

  const visible = (): boolean => doc.visibilityState !== 'hidden';

  function accumulate(): void {
    const ts = now();
    // 不可见的时间不算阅读：切到别的标签页挂一小时不该变成「停留一小时」
    if (lastTick > 0 && visible()) dwellMs += Math.max(0, ts - lastTick);
    lastTick = ts;
  }

  // 切后台的瞬间就把停留结掉，否则「隐藏了多久」会在回来后被整段计入
  const onVisibilityChange = (): void => {
    if (!info) return;
    if (visible()) {
      lastTick = now();
      return;
    }
    // 隐藏瞬间：lastTick 到此刻仍是可见时间，按「当时可见」结算，不能读当前状态
    const ts = now();
    if (lastTick > 0) dwellMs += Math.max(0, ts - lastTick);
    lastTick = 0;
  };
  doc.addEventListener?.('visibilitychange', onVisibilityChange);

  function build(): FootprintSession | null {
    if (!info) return null;
    const endTs = now();
    const session: FootprintSession = {
      contentId: info.contentId,
      title: info.title,
      section: info.section,
      startTs,
      endTs,
      maxProgress,
      dwellMs: Math.round(dwellMs),
      paragraphsRead,
    };
    return session;
  }

  return {
    get active() {
      return info !== null;
    },
    start(next) {
      if (info) return;
      info = next;
      startTs = now();
      lastTick = startTs;
      dwellMs = 0;
      maxProgress = 0;
      paragraphsRead = 0;
      reportedDwellMs = 0;
    },
    update(input) {
      if (!info) return;
      accumulate();
      maxProgress = Math.max(maxProgress, Math.min(1, Math.max(0, input.progress)));
      const count = Math.max(0, Math.round(input.paragraphCount * maxProgress));
      paragraphsRead = Math.max(paragraphsRead, count);
    },
    checkpoint() {
      if (!info) return;
      accumulate();
      const delta = dwellMs - reportedDwellMs;
      if (delta < MIN_DWELL_MS) return;
      const session = build();
      if (!session) return;
      session.dwellMs = Math.round(delta);
      reportedDwellMs = dwellMs;
      options.onEnd?.(session);
    },
    end() {
      if (!info) return;
      accumulate();
      const session = build();
      doc.removeEventListener?.('visibilitychange', onVisibilityChange);
      info = null;
      lastTick = 0;
      if (session && reportedDwellMs > 0) {
        session.dwellMs = Math.max(0, Math.round(dwellMs - reportedDwellMs));
      }
      reportedDwellMs = 0;
      // 太短的停留（含打开即关闭）不落盘，避免「点开就关」污染日统计
      if (session && session.dwellMs >= MIN_DWELL_MS && options.onEnd) options.onEnd(session);
    },
  };
}
