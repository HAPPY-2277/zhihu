import { hitTest, ORBIT_INNER, ORBIT_OUTER, type LayoutStar, type SceneLayout } from './layout';
import { paletteAt } from './palette';
import { easeOutCubic, ENTRY_DURATION_MS, readSize, type SceneCallbacks, type SceneHandle } from './types';

/**
 * 2D 降级渲染（T4-7）：同一份 SceneLayout，换成 Canvas 2D。
 *
 * 触发条件是 WebGL 不可用或上下文丢失（验收 4-8）；MUST NOT 白屏。
 * 数据、聚合、解读一律不动，连颜色都取同一套调色板；降级后没有透视和旋转，
 * 用「拖动平移 + 滚轮缩放」补回同一份可操作性。
 */

interface DustPoint {
  x: number;
  y: number;
  r: number;
  a: number;
}

function createDust(count: number): DustPoint[] {
  let seed = 20261203;
  const rand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4_294_967_296;
  };
  const points: DustPoint[] = [];
  for (let i = 0; i < count; i += 1) {
    points.push({ x: rand(), y: rand(), r: 0.4 + rand() * 1.2, a: 0.15 + rand() * 0.45 });
  }
  return points;
}

export function createScene2D(container: HTMLElement, callbacks: SceneCallbacks): SceneHandle {
  const canvas = document.createElement('canvas');
  canvas.className = 'scene-canvas scene-canvas-2d';
  container.append(canvas);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('canvas 2d context unavailable');
  // 单独起一个非空常量：闭包里才能保住类型收窄（TS 不把 null 检查带进闭包）
  const ctx: CanvasRenderingContext2D = context;

  const dust = createDust(260);
  let layout: SceneLayout | null = null;
  let highlightId: string | null = null;
  let hoverId: string | null = null;
  let entryStartedAt = performance.now();
  let disposed = false;
  let size = readSize(container);
  /** 适配画布的基准缩放；zoom 是用户滚轮叠上去的倍数 */
  let baseScale = 1;
  let zoom = 1;
  let scale = 1;
  /** 相对舞台中心的平移量（像素），拖拽改的就是它 */
  let panX = 0;
  let panY = 0;
  let offsetX = 0;
  let offsetY = 0;
  let dragFrom: { x: number; y: number; panX: number; panY: number; moved: number } | null = null;
  const MAX_PAN_RATIO = 0.35;
  const MIN_ZOOM = 0.6;
  const MAX_ZOOM = 3;
  const DRAG_THRESHOLD = 6;

  /** 把 zoom / pan 折算进 scale 与画布原点，绘制与命中测试都读这两个值 */
  function syncView(): void {
    scale = baseScale * zoom;
    offsetX = size.width / 2 + panX;
    offsetY = size.height / 2 + panY;
  }

  function clampPan(): void {
    // 放大后视野里能容纳的偏移更小，除以 zoom 免得一拖就把星系整团推出画面
    const reach = Math.max(1, zoom);
    const maxX = (size.width * MAX_PAN_RATIO) / reach;
    const maxY = (size.height * MAX_PAN_RATIO) / reach;
    panX = Math.min(maxX, Math.max(-maxX, panX));
    panY = Math.min(maxY, Math.max(-maxY, panY));
  }

  function resize(): void {
    size = readSize(container);
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(size.width * ratio);
    canvas.height = Math.round(size.height * ratio);
    canvas.style.width = `${size.width}px`;
    canvas.style.height = `${size.height}px`;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const extent = Math.max(48, layout?.extent ?? 48);
    baseScale = Math.min(size.width, size.height) / (2 * (extent + 22));
    clampPan();
    syncView();
  }

  function toScreen(x: number, z: number): { x: number; y: number } {
    return { x: offsetX + x * scale, y: offsetY + z * scale };
  }

  function toWorld(clientX: number, clientY: number): { x: number; z: number } {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (clientX - rect.left - offsetX) / scale,
      z: (clientY - rect.top - offsetY) / scale,
    };
  }

  function setLayout(next: SceneLayout): void {
    layout = next;
    entryStartedAt = performance.now();
    resize();
  }

  function setHighlight(contentId: string | null): void {
    highlightId = contentId;
  }

  function drawStar(star: LayoutStar, scaleFactor: number): void {
    const point = toScreen(star.x, star.z);
    const radius = Math.max(1.4, star.radius * scale * scaleFactor);
    const color = paletteAt(star.palette);
    const active = star.contentId === highlightId || star.contentId === hoverId;

    const glow = ctx.createRadialGradient(point.x, point.y, 0, point.x, point.y, radius * 4.2);
    glow.addColorStop(0, `${color}${active ? 'cc' : '66'}`);
    glow.addColorStop(0.45, `${color}22`);
    glow.addColorStop(1, `${color}00`);
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(point.x, point.y, radius * 4.2, 0, Math.PI * 2);
    ctx.fill();

    // 亮度 ∝ 完读率：低进度的星球压暗，看起来就是「只亮了一点」
    ctx.globalAlpha = 0.35 + 0.65 * star.brightness;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;

    if (active) {
      ctx.strokeStyle = 'rgba(255,255,255,0.8)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(point.x, point.y, radius + 5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  function draw(): void {
    if (!ctx) return;
    const elapsed = (performance.now() - entryStartedAt) / ENTRY_DURATION_MS;
    const eased = easeOutCubic(elapsed);

    ctx.clearRect(0, 0, size.width, size.height);
    const backdrop = ctx.createRadialGradient(
      size.width * 0.5,
      size.height * 0.45,
      0,
      size.width * 0.5,
      size.height * 0.45,
      Math.max(size.width, size.height) * 0.75,
    );
    backdrop.addColorStop(0, 'rgba(24,26,58,0.75)');
    backdrop.addColorStop(1, 'rgba(5,6,15,0)');
    ctx.fillStyle = backdrop;
    ctx.fillRect(0, 0, size.width, size.height);

    ctx.fillStyle = '#9fb6ff';
    for (const point of dust) {
      ctx.globalAlpha = point.a * eased;
      ctx.beginPath();
      ctx.arc(point.x * size.width, point.y * size.height, point.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    syncView();

    if (!layout || layout.empty) return;

    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(0.88 + 0.12 * eased, 0.88 + 0.12 * eased);
    ctx.translate(-offsetX, -offsetY);

    for (const galaxy of layout.galaxies) {
      const color = paletteAt(galaxy.palette);
      const centerScreen = toScreen(galaxy.x, galaxy.z);
      for (let step = 0; step <= 3; step += 1) {
        const orbit = ORBIT_INNER + ((ORBIT_OUTER - ORBIT_INNER) * step) / 3;
        ctx.strokeStyle = color;
        ctx.globalAlpha = step === 0 ? 0.26 : 0.1;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(centerScreen.x, centerScreen.y, orbit * scale, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.globalAlpha = 0.8 * eased;
      ctx.fillStyle = color;
      ctx.font = '600 13px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(galaxy.section, centerScreen.x, centerScreen.y - 12);
      ctx.globalAlpha = 1;
    }

    for (const star of layout.stars) {
      drawStar(star, 0.6 + 0.4 * eased);
    }
    ctx.restore();

    // 时间轴图例：内圈 00:00 → 外圈 24:00，2D 下没有轨道纵深，靠一行说明补语义
    ctx.fillStyle = 'rgba(159,182,255,0.55)';
    ctx.font = '11px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText('轨道内圈 00:00 · 外圈 24:00', size.width - 16, size.height - 14);
  }

  function frame(): void {
    if (disposed) return;
    if (!document.hidden) draw();
    requestAnimationFrame(frame);
  }

  const onPointerDown = (event: PointerEvent): void => {
    if (!layout || layout.empty) return;
    // 捕获指针：拖到画布外（包括面板上方）也继续跟手
    canvas.setPointerCapture(event.pointerId);
    dragFrom = { x: event.clientX, y: event.clientY, panX, panY, moved: 0 };
    canvas.style.cursor = 'grabbing';
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (dragFrom) {
      const dx = event.clientX - dragFrom.x;
      const dy = event.clientY - dragFrom.y;
      dragFrom.moved = Math.max(dragFrom.moved, Math.hypot(dx, dy));
      panX = dragFrom.panX + dx;
      panY = dragFrom.panY + dy;
      clampPan();
      syncView();
      return;
    }
    const star = layout ? hitTest(layout, toWorld(event.clientX, event.clientY), 6 / scale) : null;
    const nextId = star?.contentId ?? null;
    canvas.style.cursor = star ? 'pointer' : 'grab';
    if (nextId !== hoverId) {
      hoverId = nextId;
      callbacks.onHover(star);
    }
  };

  const onPointerLeave = (): void => {
    if (dragFrom) return;
    if (hoverId !== null) {
      hoverId = null;
      callbacks.onHover(null);
    }
  };

  const onPointerUp = (event: PointerEvent): void => {
    if (!layout) return;
    if (dragFrom) {
      const moved = dragFrom.moved;
      dragFrom = null;
      canvas.style.cursor = 'grab';
      // 拖动过就不算点击，否则平移一次会顺手把星球选走
      if (moved > DRAG_THRESHOLD) return;
    }
    const star = hitTest(layout, toWorld(event.clientX, event.clientY), 6 / scale);
    if (star) callbacks.onSelect(star);
  };

  /** 滚轮缩放钉住鼠标下的那个世界坐标，缩放后光标指的还是同一颗星 */
  const onWheel = (event: WheelEvent): void => {
    if (!layout || layout.empty) return;
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const mx = event.clientX - rect.left;
    const my = event.clientY - rect.top;
    const worldX = (mx - offsetX) / scale;
    const worldZ = (my - offsetY) / scale;
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * (event.deltaY > 0 ? 0.88 : 1.14)));
    if (next === zoom) return;
    zoom = next;
    panX = mx - worldX * baseScale * zoom - size.width / 2;
    panY = my - worldZ * baseScale * zoom - size.height / 2;
    clampPan();
    syncView();
  };

  /** 双击回到全局视角，缩太近或拖太远时的退路 */
  const onDoubleClick = (): void => {
    zoom = 1;
    panX = 0;
    panY = 0;
    syncView();
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerleave', onPointerLeave);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('dblclick', onDoubleClick);

  const observer = new ResizeObserver(() => resize());
  observer.observe(container);

  resize();
  requestAnimationFrame(frame);

  return {
    kind: '2d',
    setLayout,
    setHighlight,
    resize,
    destroy() {
      disposed = true;
      observer.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('dblclick', onDoubleClick);
      canvas.remove();
      layout = null;
    },
  };
}
