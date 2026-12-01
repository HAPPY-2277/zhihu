// 拖拽与位置持久化（plan §6 T2-5）。位置用「距视口右/下 px」存，跨站统一，
// 避免页面滚动或 SPA 跳转后错位；写入只在松手时发生，拖动过程不碰 storage。

import type { PetPosition } from '../../shared/types';

/** 默认位：右下角，避开知乎侧栏与「回到顶部」（R04） */
export const DEFAULT_POSITION: PetPosition = { right: 24, bottom: 96 };
/** 桌宠边长，与 style.ts 的 .zhpet-pet 保持一致 */
export const PET_SIZE = 128;
const EDGE_GAP = 8;
/** 位移小于该值视为点击抖动，不写盘（2-4 的误差预算 10px 之内） */
const DRAG_THRESHOLD = 2;

export interface Viewport {
  width: number;
  height: number;
}

/** 纯函数：把位置夹进视口，防止拖出屏幕后再也拖不回来 */
export function clampPosition(pos: PetPosition, viewport: Viewport): PetPosition {
  const maxRight = Math.max(EDGE_GAP, viewport.width - PET_SIZE - EDGE_GAP);
  const maxBottom = Math.max(EDGE_GAP, viewport.height - PET_SIZE - EDGE_GAP);
  return {
    right: Math.min(maxRight, Math.max(EDGE_GAP, Math.round(pos.right))),
    bottom: Math.min(maxBottom, Math.max(EDGE_GAP, Math.round(pos.bottom))),
  };
}

/** 位置落在宿主元素上（宿主本身就是 fixed 容器，桌宠在它内部原点） */
export function applyPosition(element: HTMLElement, pos: PetPosition): void {
  element.style.right = `${pos.right}px`;
  element.style.bottom = `${pos.bottom}px`;
}

export interface DragHandle {
  destroy(): void;
}

export interface DragOptions {
  /** 与实例生命周期共用一个 signal（E04），abort 即摘除全部监听 */
  signal: AbortSignal;
  /** 当前位置，拖动起点用它算增量 */
  getPosition(): PetPosition;
  /** 松手后回调，由调用方写 storage */
  onDrop(pos: PetPosition): void;
  /** 拖动过程中的位置变化，用于移动元素 */
  onMove(pos: PetPosition): void;
}

export function attachDrag(element: HTMLElement, options: DragOptions): DragHandle {
  const { signal } = options;
  let startX = 0;
  let startY = 0;
  let startPos: PetPosition | null = null;
  let moved = false;
  let dragging = false;

  const viewport = (): Viewport => ({ width: window.innerWidth, height: window.innerHeight });

  function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    dragging = true;
    moved = false;
    startX = event.clientX;
    startY = event.clientY;
    startPos = options.getPosition();
    // 捕获指针：拖到宿主外也能继续收到 move，松手位置才准
    element.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: PointerEvent): void {
    if (!dragging || !startPos) return;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    if (!moved && Math.abs(dx) <= DRAG_THRESHOLD && Math.abs(dy) <= DRAG_THRESHOLD) return;
    moved = true;
    options.onMove(
      clampPosition({ right: startPos.right - dx, bottom: startPos.bottom - dy }, viewport()),
    );
  }

  function endDrag(event: PointerEvent): void {
    if (!dragging) return;
    dragging = false;
    if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
    if (!moved) {
      startPos = null;
      return;
    }
    startPos = null;
    options.onDrop(options.getPosition());
  }

  // 视口变小后位置可能落到屏幕外，重新夹一次并在夹动时写盘
  function onResize(): void {
    const next = clampPosition(options.getPosition(), viewport());
    const current = options.getPosition();
    if (next.right === current.right && next.bottom === current.bottom) return;
    options.onMove(next);
    options.onDrop(next);
  }

  element.addEventListener('pointerdown', onPointerDown, { signal });
  element.addEventListener('pointermove', onPointerMove, { signal });
  element.addEventListener('pointerup', endDrag, { signal });
  element.addEventListener('pointercancel', endDrag, { signal });
  window.addEventListener('resize', onResize, { passive: true, signal });

  return {
    destroy() {
      // 监听器随 signal abort 自动摘除，这里只兜底清掉捕获状态
      dragging = false;
      startPos = null;
    },
  };
}
