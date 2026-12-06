import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import kanshanAvatar from './assets/kanshan-avatar.png';
import { aggregateDay, isEmptyAggregate, type DayAggregate } from '../shared/footprint';
import type { NeighborItem } from '../shared/messages';
import type { FootprintDay } from '../shared/types';
import { clearAllLocalData, clearDemo, loadDashboardData, seedDemo, bytesInUse, type DashboardData } from './data';
import DebugPanel, { type DashboardSnapshot } from './debug-panel';
import { formatDwell, formatPercent, shortDate, weekdayOf } from './format';
import { interpretDay, RHYTHM_LABEL, type Interpretation } from './interpret';
import { fetchNeighbors, NEIGHBOR_FAIL_TEXT, type NeighborFailReason } from './neighbors';
import { buildLayout, type LayoutStar, type SceneLayout } from './scene/layout';
import { createScene2D } from './scene/scene2d';
import { createScene3D } from './scene/scene3d';
import { hasWebGL } from './scene/webgl';
import type { SceneCallbacks, SceneHandle } from './scene/types';

type RendererKind = '3d' | '2d';

type NeighborState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; items: NeighborItem[] }
  | { status: 'fail'; reason: NeighborFailReason };

interface DashboardDebug {
  readyAt: number;
  renderer: RendererKind;
  source: 'real' | 'demo';
  /** 当前日期画出的星球数（验收脚本取数用，不参与渲染） */
  stars: number;
  firstStar: string | null;
  select(contentId: string | null): void;
  setRenderer(kind: RendererKind): void;
  seed(): Promise<void>;
  /** 清空全部本地数据（T5-6）；验收脚本用它拿清空后的字节数 */
  clearAll(): Promise<{ removed: number; bytes: number }>;
  bytes(): Promise<number>;
  /** 调试面板的只读快照（不新增数据通路，字段都来自页面已有状态） */
  snapshot(): DashboardSnapshot;
  /** 调试面板切数据源，等价于顶栏按钮 */
  reload(source: 'real' | 'demo'): Promise<void>;
  clearDemo(): Promise<void>;
}

declare global {
  interface Window {
    __zhpetDash?: DashboardDebug;
  }
}

const EMPTY_DAY = (date: string): FootprintDay => ({ date, sessions: [] });

/** KPI 用短口径：分钟优先，超过 3 小时才切小时，保证一格放得下 */
function formatDwellShort(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes <= 0) return '0 分';
  if (minutes < 180) return `${minutes} 分`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours}h${rest}m` : `${hours}h`;
}

function clockOf(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function useScene(
  containerRef: RefObject<HTMLDivElement | null>,
  layout: SceneLayout,
  kind: RendererKind,
  onFail: () => void,
  onSelect: (star: LayoutStar) => void,
  selectedId: string | null,
  onHover: (star: LayoutStar | null) => void,
): MutableRefObject<SceneHandle | null> {
  const sceneRef = useRef<SceneHandle | null>(null);

  useEffect(() => {
    const element = containerRef.current;
    if (!element || layout.empty) return;

    const callbacks: SceneCallbacks = {
      onHover,
      onSelect,
      onFail,
    };

    let scene: SceneHandle;
    try {
      // 兜底：状态里是 3d 但本机不支持时直接走 2D，不先让 Three.js 报一次上下文错误
      if (kind === '3d' && !hasWebGL()) {
        onFail();
        return;
      }
      scene = kind === '3d' ? createScene3D(element, callbacks) : createScene2D(element, callbacks);
    } catch (error) {
      // 建 3D 场景就失败（驱动/上下文异常）时直接降级，不留给用户一个空画布
      console.warn('[zhpet-dashboard] 初始化渲染器失败，切 2D', error);
      onFail();
      return;
    }
    scene.setLayout(layout);
    scene.setHighlight(selectedId);
    sceneRef.current = scene;

    // 首帧标记：验收 4-2 用 performance.now() 读，不靠人眼估
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (window.__zhpetDash) window.__zhpetDash.readyAt = performance.now();
      });
    });

    return () => {
      scene.destroy();
      sceneRef.current = null;
    };
    // selectedId 不进依赖：换选中只调 setHighlight，重建场景会丢掉相机角度
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, kind, onFail, onSelect, onHover, containerRef]);

  return sceneRef;
}

export default function App(): React.ReactElement {
  const [now] = useState(() => Date.now());
  // `?demo=1` 可直接进演示视图：录制与评委演示时少点一步，也方便验收脚本复现首帧
  const [initialSource] = useState<'real' | 'demo'>(() =>
    new URLSearchParams(window.location.search).get('demo') === '1' ? 'demo' : 'real',
  );
  const [source, setSource] = useState<'real' | 'demo'>(initialSource);
  const [data, setData] = useState<DashboardData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hover, setHover] = useState<LayoutStar | null>(null);
  const [pointer, setPointer] = useState({ x: 0, y: 0 });
  const [kind, setKind] = useState<RendererKind>(() => (hasWebGL() ? '3d' : '2d'));
  const [webglAvailable] = useState(() => hasWebGL());
  const [neighbors, setNeighbors] = useState<NeighborState>({ status: 'idle' });
  const [neighborReload, setNeighborReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  /** 清空全部数据的两步确认（T5-6）：第一次点只是「上膛」，4s 内再点一次才真清 */
  const [clearArmed, setClearArmed] = useState(false);
  /** 调试面板：`?debug=1` 直接展开，或 Ctrl+Shift+D 随时开关 */
  const [debugOpen, setDebugOpen] = useState(
    () => new URLSearchParams(window.location.search).get('debug') === '1',
  );

  const stageRef = useRef<HTMLDivElement | null>(null);
  const onHover = useCallback((star: LayoutStar | null) => setHover(star), []);

  const reload = useCallback(
    async (nextSource: 'real' | 'demo') => {
      setLoadError(null);
      try {
        const loaded = await loadDashboardData(nextSource, Date.now());
        setData(loaded);
        setSource(loaded.source);
        const dates = loaded.week.days.map((point) => point.date);
        const latestWithData = [...loaded.days].reverse().find((day) => day.sessions.length > 0)?.date;
        const fallback = dates[dates.length - 1] ?? '';
        setSelectedDate(latestWithData && dates.includes(latestWithData) ? latestWithData : fallback);
        setSelectedId(null);
      } catch (error) {
        console.error('[zhpet-dashboard] 读取足迹失败', error);
        setLoadError('读取本地足迹失败，请刷新重试。');
      }
    },
    [],
  );

  useEffect(() => {
    void reload(initialSource);
  }, [reload, initialSource]);

  const day = useMemo<FootprintDay>(() => {
    if (!data || !selectedDate) return EMPTY_DAY('1970-01-01');
    return data.days.find((item) => item.date === selectedDate) ?? EMPTY_DAY(selectedDate);
  }, [data, selectedDate]);

  const aggregate = useMemo<DayAggregate>(() => aggregateDay(day), [day]);
  const empty = isEmptyAggregate(aggregate);
  const interpretation = useMemo<Interpretation>(() => interpretDay(aggregate), [aggregate]);
  const layout = useMemo<SceneLayout>(() => buildLayout(aggregate), [aggregate]);

  // 左栏两张图都由当日 sessions 现算，不进 shared 契约，也不影响星图
  const hours = useMemo<number[]>(() => {
    const buckets = Array.from({ length: 24 }, () => 0);
    for (const session of day.sessions) {
      const hour = new Date(session.startTs).getHours();
      buckets[hour] = (buckets[hour] ?? 0) + session.dwellMs;
    }
    return buckets;
  }, [day]);

  const hourMax = useMemo(() => Math.max(0, ...hours), [hours]);
  const peakHour = useMemo(() => {
    if (hourMax <= 0) return null;
    return hours.indexOf(hourMax);
  }, [hours, hourMax]);

  const sectionShares = useMemo(() => {
    const totals = new Map<string, number>();
    for (const session of day.sessions) {
      totals.set(session.section, (totals.get(session.section) ?? 0) + session.dwellMs);
    }
    const entries = [...totals.entries()]
      .map(([section, dwellMs]) => ({ section, dwellMs }))
      .sort((a, b) => b.dwellMs - a.dwellMs);
    const sum = entries.reduce((acc, item) => acc + item.dwellMs, 0);
    if (sum <= 0) return [];
    const top = entries.slice(0, 4);
    const restDwell = entries.slice(4).reduce((acc, item) => acc + item.dwellMs, 0);
    const list = restDwell > 0 ? [...top, { section: '其他', dwellMs: restDwell }] : top;
    return list.map((item) => ({ ...item, pct: item.dwellMs / sum }));
  }, [day]);

  const selectedStar = useMemo(
    () => (selectedId ? layout.stars.find((star) => star.contentId === selectedId) ?? null : null),
    [layout, selectedId],
  );

  const onFail = useCallback(() => setKind('2d'), []);
  const onSelect = useCallback((star: LayoutStar) => setSelectedId(star.contentId), []);
  const sceneRef = useScene(stageRef, layout, kind, onFail, onSelect, selectedId, onHover);

  useEffect(() => {
    sceneRef.current?.setHighlight(selectedId);
  }, [sceneRef, selectedId]);

  // 选中星球换了，就重查邻居：标题是 Query（plan §2.4）
  const neighborTarget = selectedStar?.title ?? aggregate.longest?.title ?? null;
  useEffect(() => {
    if (!neighborTarget) {
      setNeighbors({ status: 'idle' });
      return;
    }
    // 演示数据是虚构的，拿去查真实接口只会得到更差的演示效果，也不符合 R06
    if (source === 'demo') {
      setNeighbors({ status: 'fail', reason: 'empty' });
      return;
    }
    let cancelled = false;
    setNeighbors({ status: 'loading' });
    void fetchNeighbors({ title: neighborTarget, endpoint: data?.proxyEndpoint ?? null }).then((result) => {
      if (cancelled) return;
      setNeighbors(result.ok ? { status: 'ok', items: result.items } : { status: 'fail', reason: result.reason });
    });
    return () => {
      cancelled = true;
    };
  }, [neighborTarget, source, data?.proxyEndpoint, neighborReload]);

  const handleSeed = useCallback(async () => {
    setBusy(true);
    try {
      await seedDemo(Date.now());
      await reload('demo');
      setToast('已灌入演示数据，只写在 demo key，真实足迹没动。');
    } finally {
      setBusy(false);
    }
  }, [reload]);

  const handleClearDemo = useCallback(async () => {
    setBusy(true);
    try {
      await clearDemo();
      await reload('real');
      setToast('演示数据已清除。');
    } finally {
      setBusy(false);
    }
  }, [reload]);

  const runClearAll = useCallback(async (): Promise<{ removed: number; bytes: number }> => {
    setBusy(true);
    const result = await clearAllLocalData();
    try {
      setClearArmed(false);
      await reload('real');
      setToast(
        result.removed < 0
          ? '清空失败：有 key 没删掉，请重试。'
          : `已清空 ${result.removed} 个 key，剩余占用 ${result.bytes} 字节。`,
      );
    } finally {
      setBusy(false);
    }
    return result;
  }, [reload]);

  const handleClearAll = useCallback(() => {
    if (!clearArmed) {
      setClearArmed(true);
      setToast('再点一次「确认清空」，会连设置与缓存一起清掉。');
      return;
    }
    void runClearAll();
  }, [clearArmed, runClearAll]);

  // 4s 没点第二下就自动退回，避免误触
  useEffect(() => {
    if (!clearArmed) return;
    const timer = window.setTimeout(() => setClearArmed(false), 4000);
    return () => window.clearTimeout(timer);
  }, [clearArmed]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'd') {
        event.preventDefault();
        setDebugOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    window.__zhpetDash = {
      readyAt: window.__zhpetDash?.readyAt ?? 0,
      renderer: kind,
      source,
      stars: layout.stars.length,
      firstStar: layout.stars[0]?.contentId ?? null,
      select: (contentId) => setSelectedId(contentId),
      setRenderer: (next) => setKind(next),
      seed: handleSeed,
      clearAll: runClearAll,
      bytes: bytesInUse,
      snapshot: () => ({
        renderer: kind,
        webgl: webglAvailable,
        source,
        preview: data?.preview ?? false,
        demoAvailable: data?.demoAvailable ?? false,
        date: selectedDate,
        stars: layout.stars.length,
        firstStar: layout.stars[0]?.contentId ?? null,
        selectedId,
        dwellMs: aggregate.totalDwellMs,
        avgProgress: aggregate.avgProgress,
        sessions: aggregate.sessionCount,
        readyAt: window.__zhpetDash?.readyAt ?? 0,
        proxy: data?.proxyEndpoint ?? null,
      }),
      reload,
      clearDemo: handleClearDemo,
    };
  }, [
    kind,
    source,
    layout,
    selectedDate,
    selectedId,
    data,
    aggregate,
    webglAvailable,
    handleSeed,
    handleClearDemo,
    reload,
    runClearAll,
  ]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const week = data?.week.days ?? [];
  const weekMax = Math.max(1, ...week.map((point) => point.dwellMs));
  const rhythmTotal = Math.max(1, aggregate.sessionCount);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <img src={kanshanAvatar} alt="" />
          </span>
          <div>
            <h1>足迹宇宙</h1>
            <p>看山伴读 · 今天的阅读长成了什么样</p>
          </div>
        </div>

        <div className="badges">
          {data?.preview ? <span className="badge badge-preview">预览模式</span> : null}
          {source === 'demo' ? <span className="badge badge-demo" id="demo-badge">演示数据 · 非真实记录</span> : null}
          <span className={`badge badge-render ${kind === '2d' ? 'is-2d' : ''}`} id="renderer-badge">
            {kind === '3d' ? 'WebGL 3D' : 'Canvas 2D 降级'}
          </span>
        </div>

        <div className="controls">
          <label className="select-wrap">
            <span>日期</span>
            <select
              id="date-select"
              value={selectedDate}
              onChange={(event) => {
                setSelectedDate(event.target.value);
                setSelectedId(null);
              }}
            >
              {data?.week.days.map((point) => (
                <option key={point.date} value={point.date}>
                  {shortDate(point.date)} {weekdayOf(point.date)}
                </option>
              ))}
            </select>
          </label>

          {source === 'demo' ? (
            <button type="button" className="btn" onClick={() => void reload('real')}>
              切回真实数据
            </button>
          ) : null}

          {source === 'real' && data?.demoAvailable ? (
            <button type="button" className="btn" id="view-demo" onClick={() => void reload('demo')}>
              查看演示数据
            </button>
          ) : null}

          <button type="button" className="btn" id="seed-demo" disabled={busy} onClick={() => void handleSeed()}>
            灌入演示数据
          </button>

          {data?.demoAvailable || source === 'demo' ? (
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void handleClearDemo()}>
              清除演示
            </button>
          ) : null}

          <button
            type="button"
            className="btn btn-ghost"
            id="toggle-renderer"
            disabled={!webglAvailable}
            onClick={() => setKind((prev) => (prev === '3d' ? '2d' : '3d'))}
            title={webglAvailable ? '强制切 2D 验证降级' : '本机 WebGL 不可用，已自动降级'}
          >
            {kind === '3d' ? '切 2D' : webglAvailable ? '切 3D' : '仅 2D'}
          </button>

          <button
            type="button"
            className={`btn ${debugOpen ? 'btn-primary' : 'btn-ghost'}`}
            id="toggle-debug"
            onClick={() => setDebugOpen((prev) => !prev)}
            title="调试面板（Ctrl+Shift+D）"
          >
            调试
          </button>

          <button
            type="button"
            className={`btn ${clearArmed ? 'btn-danger' : 'btn-ghost'}`}
            id="clear-all"
            disabled={busy}
            onClick={handleClearAll}
            title="清空足迹、演示数据、引子缓存与设置；不可撤销"
          >
            {clearArmed ? '确认清空' : '清空全部数据'}
          </button>
        </div>
      </header>

      {loadError ? <p className="load-error">{loadError}</p> : null}

      <main className="layout">
        <aside className="panel panel-left">
          <section className="block portrait-block">
            <h2><span className="block-no">01</span>今日星象</h2>
            <p className="portrait" id="portrait">
              {interpretation.portrait}
            </p>
            <span className="source-tag">{interpretation.source === 'empty' ? '等待第一颗星' : '本地规则生成 · 离线可复现'}</span>
          </section>

          <section className="block">
            <h2><span className="block-no">02</span>今夜停留分布</h2>
            <p className="block-sub">
              {peakHour === null ? '还没有可画的时段' : `${peakHour} 时最亮 · 共 ${formatDwell(aggregate.totalDwellMs)}`}
            </p>
            {/* key 跟着日期走：换一天就重挂载，柱子的入场动画才会重播 */}
            <div className="hour-chart" id="hour-chart" key={`hours-${selectedDate}`} role="img" aria-label="按小时统计的停留时长">
              {hours.map((value, hour) => (
                <span key={hour} className="hour-col" title={`${hour} 时 · ${formatDwell(value)}`}>
                  <i
                    className={hour === peakHour ? 'is-peak' : ''}
                    style={{
                      height: hourMax > 0 && value > 0 ? `${Math.max(6, (value / hourMax) * 100)}%` : '0%',
                      animationDelay: `${hour * 14}ms`,
                    }}
                  />
                </span>
              ))}
            </div>
            <div className="hour-axis"><span>0</span><span>6</span><span>12</span><span>18</span><span>23</span></div>
            <p className="muted tiny">按时段叠停留时长；一篇跨小时的按开始时间归档。</p>
          </section>

          <section className="block">
            <h2><span className="block-no">03</span>星系构成</h2>
            <div className="kpi-row" id="day-kpi">
              <span><em>停留</em><b>{formatDwellShort(aggregate.totalDwellMs)}</b></span>
              <span><em>星球</em><b>{aggregate.sessionCount}</b></span>
              <span><em>平均完读</em><b>{formatPercent(aggregate.avgProgress)}</b></span>
            </div>
            <div className="section-bars" id="section-bars" key={`sections-${selectedDate}`}>
              {sectionShares.map((item, index) => (
                <div className="sec-row" key={item.section}>
                  <span className="sec-name">{item.section}</span>
                  <span className="sec-track">
                    <i style={{ width: `${item.pct * 100}%`, animationDelay: `${index * 70}ms` }} />
                  </span>
                  <em>{Math.round(item.pct * 100)}%</em>
                </div>
              ))}
              {sectionShares.length === 0 ? <p className="muted tiny">今天还没有分区数据。</p> : null}
            </div>
          </section>

          <section className="block">
            <h2><span className="block-no">04</span>阅读节奏</h2>
            <div className="rhythm" id="rhythm" key={`rhythm-${selectedDate}`}>
              {(['immersive', 'steady', 'skimming'] as const).map((band, index) => {
                const count = aggregate.rhythm[band];
                return (
                  <div className="rhythm-row" key={band}>
                    <span className="rhythm-label">{RHYTHM_LABEL[band]}</span>
                    <span className="rhythm-track">
                      <span
                        className="rhythm-fill"
                        style={{ width: `${(count / rhythmTotal) * 100}%`, animationDelay: `${index * 90}ms` }}
                      />
                    </span>
                    <span className="rhythm-count">{count}</span>
                  </div>
                );
              })}
            </div>
            <p className="muted tiny">按每分钟读几段粗分，只用来看今天是细读还是扫读。</p>
          </section>
        </aside>

        <section className="stage-wrap">
          <div
            className="stage"
            ref={stageRef}
            aria-label="今日足迹星系图"
            onPointerMove={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setPointer({ x: event.clientX - rect.left + 16, y: event.clientY - rect.top + 18 });
            }}
          >
            {empty ? (
              <div className="empty" id="empty-state">
                <div className="empty-orbit" aria-hidden="true">
                  <span />
                </div>
                <h2>今天的宇宙还黑着</h2>
                <p>{interpretation.portrait}</p>
                <p className="muted">
                  打开一篇知乎长文，读到一半，看山会开始记录停留与进度。这里只存数字，不存正文。
                </p>
                <a className="btn btn-primary" href="https://www.zhihu.com/" target="_blank" rel="noreferrer">
                  去知乎读一篇
                </a>
              </div>
            ) : null}

            {hover ? (
              <div className="tooltip" style={{ left: pointer.x, top: pointer.y }}>
                <strong>{hover.title}</strong>
                <span>
                  {hover.section} · 停留 {formatDwell(hover.dwellMs)} · 读 {formatPercent(hover.progress)}
                </span>
              </div>
            ) : null}

            {!empty ? (
              <div className="stage-hint">
                {kind === '3d' ? '拖动旋转 · 滚轮缩放 · 点星球看详情' : '拖动平移 · 滚轮缩放 · 双击复位 · 点星球看详情'}
              </div>
            ) : null}
          </div>

          <div className="legend">
            <span><i className="dot dot-size" /> 星球大小 = 停留时长</span>
            <span><i className="dot dot-bright" /> 亮度 = 完读率</span>
            <span><i className="dot dot-orbit" /> 轨道 = 当日时间轴</span>
          </div>
        </section>

        <aside className="panel panel-right">
          <section className="block">
            <h2>选中的星球</h2>
            {selectedStar ? (
              <div className="detail" id="star-detail">
                <h3>{selectedStar.title}</h3>
                <div className="detail-meta">
                  <span>{selectedStar.section}</span>
                  <span>{clockOf(selectedStar.startTs)} 开始</span>
                </div>
                <div className="progress">
                  <span style={{ width: formatPercent(selectedStar.progress) }} />
                </div>
                <dl className="detail-grid">
                  <div>
                    <dt>停留</dt>
                    <dd>{formatDwell(selectedStar.dwellMs)}</dd>
                  </div>
                  <div>
                    <dt>完读</dt>
                    <dd>{formatPercent(selectedStar.progress)}</dd>
                  </div>
                  <div>
                    <dt>轨道位置</dt>
                    <dd>{formatPercent(selectedStar.timeline)}</dd>
                  </div>
                  <div>
                    <dt>亮度</dt>
                    <dd>{formatPercent(selectedStar.brightness)}</dd>
                  </div>
                </dl>
              </div>
            ) : (
              <p className="muted">在星系里点一颗星球，这里会显示它的停留与完读。</p>
            )}
          </section>

          <section className="block">
            <h2>
              知识图谱邻居
              <button
                type="button"
                className="mini-btn"
                onClick={() => setNeighborReload((value) => value + 1)}
                disabled={!neighborTarget || source === 'demo'}
              >
                换一批
              </button>
            </h2>
            <p className="muted tiny">
              {neighborTarget ? `用《${neighborTarget.slice(0, 18)}》的标题去知乎搜相关好帖` : '选中一颗星球后再找邻居'}
            </p>

            {neighbors.status === 'loading' ? <div className="skeleton">搜索中…</div> : null}

            {neighbors.status === 'ok' ? (
              <ul className="neighbors" id="neighbors">
                {neighbors.items.map((item) => (
                  <li key={item.url}>
                    <a href={item.url} target="_blank" rel="noreferrer">
                      {item.title}
                    </a>
                    <span className="neighbor-meta">
                      {item.author || '知乎'} · {item.votes} 赞同 · {item.comments} 评论
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}

            {neighbors.status === 'fail' ? (
              <div className="degrade" id="neighbor-degrade">
                <strong>邻居区暂时空着</strong>
                <p>
                  {source === 'demo'
                    ? '演示数据是虚构的，不会拿去请求真实搜索。切回真实足迹后再试。'
                    : NEIGHBOR_FAIL_TEXT[neighbors.reason]}
                </p>
                {source === 'demo' ? null : (
                  <button
                    type="button"
                    className="mini-btn"
                    id="neighbor-retry"
                    disabled={!neighborTarget}
                    onClick={() => setNeighborReload((value) => value + 1)}
                  >
                    重试
                  </button>
                )}
              </div>
            ) : null}
          </section>

          <section className="block">
            <h2>最近 7 天</h2>
            <div className="trend" id="week-trend" key={`week-${selectedDate}`}>
              {week.map((point, index) => (
                <button
                  type="button"
                  key={point.date}
                  className={`trend-day ${point.date === selectedDate ? 'is-active' : ''}`}
                  onClick={() => {
                    setSelectedDate(point.date);
                    setSelectedId(null);
                  }}
                  title={`${point.date} · ${formatDwell(point.dwellMs)}`}
                >
                  <span className="trend-bar-wrap">
                    <span
                      className="trend-bar"
                      style={{
                        height: `${Math.max(4, (point.dwellMs / weekMax) * 100)}%`,
                        animationDelay: `${index * 55}ms`,
                      }}
                    />
                  </span>
                  <span className="trend-label">{shortDate(point.date)}</span>
                </button>
              ))}
            </div>
          </section>
        </aside>
      </main>

      {toast ? <div className="toast">{toast}</div> : null}

      <DebugPanel open={debugOpen} onClose={() => setDebugOpen(false)} />

      <footer className="footnote">
        只记录停留时长、进度与分区；不保存正文、不绑定账号。数据留在本机，14 天后自动清理。
      </footer>
    </div>
  );
}
