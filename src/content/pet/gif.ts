// GIF 播放（plan §6 T2-2）。E06：动画 GIF 不能暂停/seek，重播只能重新赋值 src；
// 双 <img> 交替挂载避免白闪，六段全量预加载保证运行时零额外请求。
import type { PetState } from './machine';

const FILE_BY_STATE: Record<PetState, string> = {
  greet: '打招呼_4秒_320x320_20fps_透明.gif',
  idle: '待机_5秒_320x320_20fps_透明.gif',
  wander: '晃悠_320x320_3秒_20fps_透明.gif',
  working: '电脑_6秒_320x320_20fps_透明.gif',
  sleepy: '瞌睡_5秒_320x320_20fps_透明.gif',
  hook: '运球_4秒_320x320_20fps_透明.gif',
};

/** 素材是扩展内资源，必须走 getURL（manifest 的 web_accessible_resources 已声明） */
export function assetUrl(file: string): string {
  return chrome.runtime.getURL(`assets/liukanshan/${file}`);
}

export interface PetView {
  element: HTMLElement;
  setState(state: PetState): void;
  currentState(): PetState | null;
  destroy(): void;
}

export function createPetView(doc: Document): PetView {
  const element = doc.createElement('div');
  element.className = 'zhpet-pet';
  element.setAttribute('role', 'img');
  element.setAttribute('aria-label', '刘看山');

  // 固定两个 <img>：交替挂载，切态时一个在加载、一个还在显示，避免白闪
  const first = doc.createElement('img');
  first.className = 'zhpet-pet-frame is-active';
  const second = doc.createElement('img');
  second.className = 'zhpet-pet-frame';
  const frames: [HTMLImageElement, HTMLImageElement] = [first, second];
  for (const img of frames) {
    img.alt = '';
    img.draggable = false;
    element.append(img);
  }

  // 全量预加载：六段一次拉完，切态时浏览器直接命中缓存（definition_of_done）
  const preloaded = Object.values(FILE_BY_STATE).map((file) => {
    const cache = new Image();
    cache.src = assetUrl(file);
    return cache;
  });

  let active = 0;
  let current: PetState | null = null;
  let destroyed = false;

  function setState(state: PetState): void {
    if (destroyed) return;
    current = state;
    const url = assetUrl(FILE_BY_STATE[state]);
    // 用字面量下标取：元组 + 计算下标在 noUncheckedIndexedAccess 下会退化成可选
    const next = active === 0 ? frames[1] : frames[0];
    const previous = active === 0 ? frames[0] : frames[1];
    // 无论同态还是换态都重新赋值 src：GIF 只在 src 变化时从第一帧重播
    next.onload = () => {
      if (destroyed) return;
      next.classList.add('is-active');
      previous.classList.remove('is-active');
      active = 1 - active;
      next.onload = null;
    };
    next.src = url;
  }

  setState('idle');

  return {
    element,
    setState,
    currentState: () => current,
    destroy() {
      destroyed = true;
      preloaded.forEach((cache) => {
        cache.src = '';
      });
      preloaded.length = 0;
      element.remove();
    },
  };
}
