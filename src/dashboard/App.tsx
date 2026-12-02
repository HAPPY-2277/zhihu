import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import { aggregateDay, isEmptyAggregate, type DayAggregate } from '../shared/footprint';
import type { NeighborItem } from '../shared/messages';
import type { FootprintDay } from '../shared/types';
import { clearAllLocalData, clearDemo, loadDashboardData, seedDemo, bytesInUse, type DashboardData } from './data';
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
}

declare global {
  interface Window {
    __zhpetDash?: DashboardDebug;
  }
}

const EMPTY_DAY = (date: string): FootprintDay => ({ date, sessions: [] });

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
    window.__zhpetDash = {
      readyAt: 0,
      renderer: kind,
      source,
      stars: layout.stars.length,
      firstStar: layout.stars[0]?.contentId ?? null,
      select: (contentId) => setSelectedId(contentId),
      setRenderer: (next) => setKind(next),
      seed: handleSeed,
      clearAll: runClearAll,
      bytes: bytesInUse,
    };
  }, [kind, source, layout, handleSeed, runClearAll]);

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
            山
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
            <h2>今日画像</h2>
            <p className="portrait" id="portrait">
              {interpretation.portrait}
            </p>
            <span className="source-tag">{interpretation.source === 'empty' ? '等待第一颗星' : '本地规则生成 · 离线可复现'}</span>
          </section>

          <section className="block">
            <h2>三条洞察</h2>
            {interpretation.insights.length > 0 ? (
              <ol className="insights" id="insights">
                {interpretation.insights.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ol>
            ) : (
              <p className="muted">还没有可说的数字。读完一篇长文再回来。</p>
            )}
          </section>

          <section className="block">
            <h2>今日数字</h2>
            <dl className="stats">
              <div>
                <dt>停留</dt>
                <dd>{formatDwell(aggregate.totalDwellMs)}</dd>
              </div>
              <div>
                <dt>星球</dt>
                <dd>{aggregate.sessionCount} 颗</dd>
              </div>
              <div>
                <dt>平均完读</dt>
                <dd>{formatPercent(aggregate.avgProgress)}</dd>
              </div>
              <div>
                <dt>主星系</dt>
                <dd>{aggregate.topSections[0]?.section ?? '—'}</dd>
              </div>
            </dl>
          </section>

          <section className="block">
            <h2>阅读节奏</h2>
            <div className="rhythm" id="rhythm">
              {(['immersive', 'steady', 'skimming'] as const).map((band) => {
                const count = aggregate.rhythm[band];
                return (
                  <div className="rhythm-row" key={band}>
                    <span className="rhythm-label">{RHYTHM_LABEL[band]}</span>
                    <span className="rhythm-track">
                      <span className="rhythm-fill" style={{ width: `${(count / rhythmTotal) * 100}%` }} />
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
                {kind === '3d' ? '拖动旋转 · 滚轮缩放 · 点星球看详情' : '点星球看详情 · 轨道外圈是当天更晚的时候'}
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
            <div className="trend" id="week-trend">
              {week.map((point) => (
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
                    <span className="trend-bar" style={{ height: `${Math.max(4, (point.dwellMs / weekMax) * 100)}%` }} />
                  </span>
                  <span className="trend-label">{shortDate(point.date)}</span>
                </button>
              ))}
            </div>
          </section>
        </aside>
      </main>

      {toast ? <div className="toast">{toast}</div> : null}

      <footer className="footnote">
        只记录停留时长、进度与分区；不保存正文、不绑定账号。数据留在本机，14 天后自动清理。
      </footer>
    </div>
  );
}
