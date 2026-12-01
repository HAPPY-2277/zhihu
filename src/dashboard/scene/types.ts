import type { LayoutStar, SceneLayout } from './layout';

/** 渲染器只暴露这三个动作：换数据、换高亮、随容器尺寸重排。切 2D 不改调用方 */
export interface SceneHandle {
  readonly kind: '3d' | '2d';
  setLayout(layout: SceneLayout): void;
  setHighlight(contentId: string | null): void;
  resize(): void;
  destroy(): void;
}

export interface SceneCallbacks {
  onHover(star: LayoutStar | null): void;
  onSelect(star: LayoutStar): void;
  /** WebGL 上下文丢失等致命失败：由上层切 2D，渲染器自己不重建 */
  onFail?(): void;
}

export interface SceneSize {
  width: number;
  height: number;
}

export function readSize(element: HTMLElement): SceneSize {
  const rect = element.getBoundingClientRect();
  return {
    width: Math.max(1, Math.round(rect.width)),
    height: Math.max(1, Math.round(rect.height)),
  };
}

/** 入场动画统一 1.2s（plan §2.4 判定准则），两个渲染器共用 */
export const ENTRY_DURATION_MS = 1200;

export function easeOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return 1 - (1 - clamped) ** 3;
}
