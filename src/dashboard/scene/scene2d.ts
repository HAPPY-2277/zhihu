import { hitTest, ORBIT_INNER, ORBIT_OUTER, type LayoutStar, type SceneLayout } from './layout';
import { paletteAt } from './palette';
import { easeOutCubic, ENTRY_DURATION_MS, readSize, type SceneCallbacks, type SceneHandle } from './types';

/**
 * 2D 降级渲染（T4-7）：同一份 SceneLayout，换成 Canvas 2D。
 *
 * 触发条件是 WebGL 不可用或上下文丢失（验收 4-8）；MUST NOT 白屏。
 * 数据、聚合、解读一律不动，连颜色都取同一套调色板，降级后只是少了透视与拖拽。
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
  let scale = 1;
  let offsetX = 0;
  let offsetY = 0;

  function resize(): void {
    size = readSize(container);
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(size.width * ratio);
    canvas.height = Math.round(size.height * ratio);
    canvas.style.width = `${size.width}px`;
    canvas.style.height = `${size.height}px`;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const extent = Math.max(48, layout?.extent ?? 48);
    scale = Math.min(size.width, size.height) / (2 * (extent + 22));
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

    offsetX = size.width / 2;
    offsetY = size.height / 2;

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

  const onPointerMove = (event: PointerEvent): void => {
    const star = layout ? hitTest(layout, toWorld(event.clientX, event.clientY), 6 / scale) : null;
    const nextId = star?.contentId ?? null;
    canvas.style.cursor = star ? 'pointer' : 'default';
    if (nextId !== hoverId) {
      hoverId = nextId;
      callbacks.onHover(star);
    }
  };

  const onPointerLeave = (): void => {
    if (hoverId !== null) {
      hoverId = null;
      callbacks.onHover(null);
    }
  };

  const onClick = (event: PointerEvent): void => {
    if (!layout) return;
    const star = hitTest(layout, toWorld(event.clientX, event.clientY), 6 / scale);
    if (star) callbacks.onSelect(star);
  };

  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerleave', onPointerLeave);
  canvas.addEventListener('pointerup', onClick);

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
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('pointerup', onClick);
      canvas.remove();
      layout = null;
    },
  };
}
