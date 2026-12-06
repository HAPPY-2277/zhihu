import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import { formatDwell, formatPercent } from './format';

/**
 * 足迹宇宙调试面板：把原本只能在控制台里敲的 window.__zhpetDash 变成可视浮窗。
 * 只读快照 + 复用同一批动作，不引入新的数据通路，避免面板本身影响验收读数。
 */
export interface DashboardSnapshot {
  renderer: '3d' | '2d';
  webgl: boolean;
  source: 'real' | 'demo';
  preview: boolean;
  demoAvailable: boolean;
  date: string;
  stars: number;
  firstStar: string | null;
  selectedId: string | null;
  dwellMs: number;
  avgProgress: number;
  sessions: number;
  readyAt: number;
  proxy: string | null;
}

interface DebugApi {
  snapshot(): DashboardSnapshot;
  bytes(): Promise<number>;
  select(contentId: string | null): void;
  setRenderer(kind: '3d' | '2d'): void;
  reload(source: 'real' | 'demo'): Promise<void>;
  clearDemo(): Promise<void>;
  seed(): Promise<void>;
  clearAll(): Promise<{ removed: number; bytes: number }>;
}

function api(): DebugApi | null {
  return (window as unknown as { __zhpetDash?: DebugApi }).__zhpetDash ?? null;
}

const PANEL_W = 300;
/** 浮窗位置存 localStorage：用 chrome.storage 会算进 5-6 的 getBytesInUse 读数 */
const POS_KEY = 'zhpet.debug.panel';
/** 低于这个宽度改成底部半屏 sheet，再拖就没意义了 */
const SHEET_MAX_W = 960;
const EDGE = 8;

interface Pos {
  x: number;
  y: number;
}

function loadPos(): Pos | null {
  try {
    const raw = window.localStorage.getItem(POS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
    if (typeof parsed.x === 'number' && typeof parsed.y === 'number') return { x: parsed.x, y: parsed.y };
  } catch {
    // 存坏了就当没存过，用默认位置，不为一个 UI 偏好拦路
  }
  return null;
}

function savePos(pos: Pos): void {
  try {
    window.localStorage.setItem(POS_KEY, JSON.stringify(pos));
  } catch {
    // 隐私模式下写不进去，忽略：下次打开回到默认位置而已
  }
}

function clampPos(x: number, y: number, height: number): Pos {
  const maxX = Math.max(EDGE, window.innerWidth - PANEL_W - EDGE);
  const maxY = Math.max(EDGE, window.innerHeight - height - EDGE);
  return { x: Math.min(Math.max(EDGE, x), maxX), y: Math.min(Math.max(EDGE, y), maxY) };
}

function copyText(text: string): void {
  void navigator.clipboard?.writeText(text).catch(() => {
    // 非安全上下文没有 clipboard API，退回 execCommand
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  });
}

interface RowProps {
  label: string;
  value: string;
  tone?: 'ok' | 'warn' | 'mute';
  /** 有值时这一行变成可点的复制按钮 */
  copy?: string | null;
  copied?: boolean;
  onCopy?: (text: string, tag: string) => void;
}

function Row({ label, value, tone, copy, copied, onCopy }: RowProps) {
  const cls = `dbg-val ${tone ? `is-${tone}` : ''}`;
  return (
    <div className="dbg-row">
      <span className="dbg-key">{label}</span>
      {copy && onCopy ? (
        <button
          type="button"
          className={`${cls} dbg-copy ${copied ? 'is-copied' : ''}`}
          onClick={() => onCopy(copy, label)}
          title={`点击复制 ${copy}`}
        >
          {copied ? '已复制' : value}
        </button>
      ) : (
        <span className={cls}>{value}</span>
      )}
    </div>
  );
}

export default function DebugPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [snap, setSnap] = useState<DashboardSnapshot | null>(null);
  const [bytes, setBytes] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState(false);
  const [pos, setPos] = useState<Pos | null>(null);
  const [sheet, setSheet] = useState(() => window.innerWidth <= SHEET_MAX_W);
  const [dragging, setDragging] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const panelRef = useRef<HTMLElement | null>(null);
  /** 只在首次拿到快照后落一次位；之后位置属于用户，不能被重算覆盖 */
  const placed = useRef(false);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  const armedTimer = useRef<number | null>(null);
  const bytesTick = useRef(0);
  const bumpAt = useRef(0);
  const copiedTimer = useRef<number | null>(null);

  /**
   * 读数刷新：交互触发为主、2s 轮询兜底。
   * bytes 是唯一会真读存储的项，每 3 次才取一次，别让面板自己扰动 getBytesInUse。
   */
  const pull = useCallback((withBytes = false) => {
    const dbg = api();
    if (!dbg) return;
    setSnap(dbg.snapshot());
    bytesTick.current += 1;
    if (withBytes || bytesTick.current % 3 === 0) {
      void dbg.bytes().then(setBytes).catch(() => setBytes(null));
    }
  }, []);

  /**
   * 交互之后不能立刻读：点星球时 setSelectedId 和 pointerup 在同一个事件周期里，
   * 马上 pull 拿到的还是交互前的快照。等两帧，React 提交与 __zhpetDash 重建都完成了。
   */
  const schedulePull = useCallback(
    (withBytes = false) => {
      requestAnimationFrame(() => requestAnimationFrame(() => pull(withBytes)));
    },
    [pull],
  );

  useEffect(() => {
    if (!open) return;
    pull(true);
    const timer = window.setInterval(() => pull(false), 2000);
    return () => window.clearInterval(timer);
  }, [open, pull]);

  // 点星球、拖完视角、切日期都算一次交互：节流 300ms 后再刷，避免拖动时每帧读快照
  useEffect(() => {
    if (!open) return;
    const bump = (): void => {
      const now = performance.now();
      if (now - bumpAt.current < 300) return;
      bumpAt.current = now;
      schedulePull(false);
    };
    document.addEventListener('pointerup', bump);
    document.addEventListener('change', bump);
    return () => {
      document.removeEventListener('pointerup', bump);
      document.removeEventListener('change', bump);
    };
  }, [open, schedulePull]);

  useEffect(() => {
    if (!armed) return;
    armedTimer.current = window.setTimeout(() => setArmed(false), 4000);
    return () => {
      if (armedTimer.current !== null) window.clearTimeout(armedTimer.current);
    };
  }, [armed]);

  useEffect(() => {
    if (copied === null) return;
    copiedTimer.current = window.setTimeout(() => setCopied(null), 1400);
    return () => {
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
    };
  }, [copied]);

  // 宽度跨过断点就切 sheet / 浮窗；回到浮窗时重新落位。
  // resize 也挂一遍：部分环境（比如设备模拟、外接屏热插拔）只给 resize 不给 media change。
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${SHEET_MAX_W}px)`);
    const sync = (): void => setSheet(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    window.addEventListener('resize', sync);
    return () => {
      mq.removeEventListener('change', sync);
      window.removeEventListener('resize', sync);
    };
  }, []);

  useEffect(() => {
    if (!open) placed.current = false;
  }, [open]);

  // 首次打开落位：优先记忆位置，没记忆就贴星图右下角，别一上来就盖住右栏。
  // 必须等 snap 到手再量高度——否则量到的是「还没挂上」那一行，落位会偏到屏幕外。
  useEffect(() => {
    if (!open || sheet || snap === null || placed.current) return;
    const el = panelRef.current;
    if (!el) return;
    placed.current = true;
    const height = el.offsetHeight;
    const saved = loadPos();
    if (saved) {
      setPos(clampPos(saved.x, saved.y, height));
      return;
    }
    const stage = document.querySelector('.stage')?.getBoundingClientRect();
    const x = stage ? stage.right - PANEL_W - 16 : window.innerWidth - PANEL_W - 18;
    const y = stage ? stage.bottom - height - 16 : window.innerHeight - height - 18;
    setPos(clampPos(x, y, height));
  }, [open, sheet, snap]);

  // 视口变了也要把面板收回来，否则会有一半飘在屏幕外
  useEffect(() => {
    if (!open || sheet) return;
    const onResize = (): void => {
      const el = panelRef.current;
      if (!el) return;
      setPos((prev) => (prev ? clampPos(prev.x, prev.y, el.offsetHeight) : prev));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [open, sheet]);

  const run = useCallback(
    async (action: () => Promise<unknown> | void) => {
      setBusy(true);
      try {
        await action();
      } catch (error) {
        console.warn('[zhpet-dashboard] 调试动作失败', error);
      } finally {
        setBusy(false);
        schedulePull(true);
      }
    },
    [schedulePull],
  );

  const onCopy = useCallback((text: string, tag: string) => {
    copyText(text);
    setCopied(tag);
  }, []);

  const onHeaderPointerDown = (event: ReactPointerEvent<HTMLElement>): void => {
    if (sheet || event.button !== 0) return;
    // 关闭按钮自己要用这次点击，别当成拖动起手
    if ((event.target as HTMLElement).closest('button')) return;
    const el = panelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    dragRef.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top };
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onHeaderPointerMove = (event: ReactPointerEvent<HTMLElement>): void => {
    const drag = dragRef.current;
    if (!drag) return;
    const height = panelRef.current?.offsetHeight ?? 420;
    setPos(clampPos(event.clientX - drag.dx, event.clientY - drag.dy, height));
  };

  const onHeaderPointerUp = (): void => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
    const rect = panelRef.current?.getBoundingClientRect();
    if (rect) savePos({ x: rect.left, y: rect.top });
  };

  if (!open) return null;

  const dbg = api();
  const position: CSSProperties = sheet
    ? { left: 0, right: 0, bottom: 0, top: 'auto', width: '100%' }
    : pos
      ? { left: pos.x, top: pos.y, right: 'auto', bottom: 'auto' }
      : { left: EDGE, top: EDGE, visibility: 'hidden' };

  return (
    <aside
      className={`dbg-panel ${sheet ? 'is-sheet' : ''} ${dragging ? 'is-dragging' : ''}`}
      id="debug-panel"
      ref={panelRef}
      style={position}
      aria-label="足迹宇宙调试面板"
    >
      <header
        className="dbg-head"
        onPointerDown={onHeaderPointerDown}
        onPointerMove={onHeaderPointerMove}
        onPointerUp={onHeaderPointerUp}
        onPointerCancel={onHeaderPointerUp}
        title={sheet ? undefined : '按住这里拖动面板'}
      >
        <span className="dbg-title">诊断 · 足迹宇宙</span>
        <span className={`dbg-pill ${snap?.renderer === '3d' ? 'is-3d' : 'is-2d'}`}>
          {snap ? (snap.renderer === '3d' ? '3D' : '2D') : '—'}
        </span>
        <button type="button" className="dbg-icon" onClick={onClose} title="收起（Ctrl+Shift+D）">
          ×
        </button>
      </header>

      {snap === null ? (
        <p className="dbg-empty">页面还没挂上 __zhpetDash，稍等一拍。</p>
      ) : (
        <>
          <section className="dbg-block">
            <div className="dbg-sub">环境</div>
            <Row label="渲染器" value={snap.renderer === '3d' ? 'WebGL 3D' : 'Canvas 2D'} />
            <Row label="WebGL" value={snap.webgl ? '可用' : '不可用'} tone={snap.webgl ? 'ok' : 'warn'} />
            <Row
              label="数据源"
              value={snap.preview ? '预览环境' : snap.source === 'demo' ? '演示数据' : '真实足迹'}
              tone={snap.source === 'demo' || snap.preview ? 'warn' : 'ok'}
            />
            <Row label="引子代理" value={snap.proxy ? '已配置' : '未配置'} tone={snap.proxy ? 'ok' : 'mute'} />
            {snap.preview ? (
              <p className="dbg-note">预览环境：没接扩展存储，写操作会静默失效，故已禁用。</p>
            ) : null}
          </section>

          <section className="dbg-block">
            <div className="dbg-sub">当日</div>
            <Row label="日期" value={snap.date || '—'} />
            <Row label="星球数" value={`${snap.stars}`} />
            <Row label="停留合计" value={snap.sessions > 0 ? formatDwell(snap.dwellMs) : '—'} />
            <Row label="平均完读" value={snap.sessions > 0 ? formatPercent(snap.avgProgress) : '—'} />
            <Row
              label="选中"
              value={snap.selectedId ?? '无'}
              tone="mute"
              copy={snap.selectedId}
              copied={copied === '选中'}
              onCopy={onCopy}
            />
          </section>

          <section className="dbg-block">
            <div className="dbg-sub">指标</div>
            <Row
              label="首帧 readyAt"
              value={snap.readyAt > 0 ? `${Math.round(snap.readyAt)} ms` : '未落值'}
              tone={snap.readyAt > 0 ? 'ok' : 'warn'}
            />
            <Row
              label="存储占用"
              value={bytes === null ? '读取中…' : `${bytes} B`}
              tone={bytes === 0 ? 'warn' : 'mute'}
            />
          </section>

          <section className="dbg-block">
            <div className="dbg-sub">页面</div>
            <Row label="视口" value={`${window.innerWidth}×${window.innerHeight}`} tone="mute" />
            <Row label="构建" value={import.meta.env.DEV ? 'dev（vite）' : '构建产物'} tone="mute" />
            <Row
              label="首星 id"
              value={snap.firstStar ?? '无'}
              tone="mute"
              copy={snap.firstStar}
              copied={copied === '首星 id'}
              onCopy={onCopy}
            />
          </section>

          <section className="dbg-block dbg-actions">
            <div className="dbg-sub">动作</div>
            <div className="dbg-grid">
              <button
                type="button"
                className="mini-btn"
                disabled={busy || !dbg || !snap.webgl}
                onClick={() => dbg?.setRenderer(snap.renderer === '3d' ? '2d' : '3d')}
              >
                切 {snap.renderer === '3d' ? '2D' : '3D'}
              </button>
              <button
                type="button"
                className="mini-btn"
                disabled={busy || !dbg || snap.stars === 0}
                onClick={() => dbg?.select(snap.selectedId ? null : snap.firstStar)}
                title="选中/取消当日第一颗星"
              >
                {snap.selectedId ? '取消选中' : '选中首星'}
              </button>
              <button type="button" className="mini-btn" disabled={busy || !dbg || snap.preview} onClick={() => void run(() => dbg?.seed())}>
                灌演示
              </button>
              <button type="button" className="mini-btn" disabled={busy || !dbg || snap.preview || snap.source === 'real'} onClick={() => void run(() => dbg?.reload('real'))}>
                切真实
              </button>
              <button type="button" className="mini-btn" disabled={busy || !dbg || snap.preview} onClick={() => void run(() => dbg?.reload('demo'))}>
                切演示
              </button>
              <button type="button" className="mini-btn" disabled={busy || !dbg || snap.preview} onClick={() => void run(() => dbg?.clearDemo())}>
                清演示
              </button>
              <button
                type="button"
                className={`mini-btn ${armed ? 'is-danger' : ''}`}
                disabled={busy || !dbg || snap.preview}
                onClick={() => {
                  if (!armed) {
                    setArmed(true);
                    return;
                  }
                  setArmed(false);
                  void run(() => dbg?.clearAll());
                }}
              >
                {armed ? '确认清空' : '清空全部'}
              </button>
              <button type="button" className="mini-btn" disabled={!dbg} onClick={() => pull(true)} title="立即刷新读数">
                刷新
              </button>
            </div>
          </section>

          <details className="dbg-raw">
            <summary>原始快照</summary>
            <pre>{JSON.stringify({ ...snap, bytes }, null, 2)}</pre>
          </details>
        </>
      )}
    </aside>
  );
}
