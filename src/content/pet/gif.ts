// GIF 播放（plan §6 T2-2）。E06：动画 GIF 不能暂停/seek，重播只能重新赋值 src；
// 双 <img> 交替挂载避免白闪，素材全量预加载保证运行时零额外请求。
import { ACTIONS, type PetAction } from './actions';
import type { PetState } from './machine';

const FILE_BY_STATE: Record<PetState, string> = {
  greet: '打招呼_4秒_320x320_20fps_透明.gif',
  idle: '待机_5秒_320x320_20fps_透明.gif',
  wander: '晃悠_320x320_3秒_20fps_透明.gif',
  working: '电脑_6秒_320x320_20fps_透明.gif',
  sleepy: '瞌睡_5秒_320x320_20fps_透明.gif',
  hook: '运球_4秒_320x320_20fps_透明.gif',
};

/**
 * 四个碰撞动作各自的 GIF：bounce/tickle/run 是原创生成素材，
 * wave 仍是官方打招呼。同一段被多个动作占用时只预加载一次。
 */
const FILE_BY_ACTION: Record<PetAction, string> = {
  bounce: ACTIONS.bounce.gif,
  tickle: ACTIONS.tickle.gif,
  run: ACTIONS.run.gif,
  wave: ACTIONS.wave.gif,
};

/** 素材是扩展内资源，必须走 getURL（manifest 的 web_accessible_resources 已声明） */
export function assetUrl(file: string): string {
  return chrome.runtime.getURL(`assets/liukanshan/${file}`);
}

export interface PetView {
  element: HTMLElement;
  setState(state: PetState): void;
  /** action 为 null 表示收工，回到当前六态对应的 GIF */
  playAction(action: PetAction | null): void;
  currentState(): PetState | null;
  currentAction(): PetAction | null;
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

  // 六态先拉：首屏 greet/idle 必须命中缓存，否则第一帧会空（E06）
  const preloaded = Array.from(new Set(Object.values(FILE_BY_STATE))).map((file) => {
    const cache = new Image();
    cache.src = assetUrl(file);
    return cache;
  });

  // 动作图每支 1MB 上下，一起拉会拖慢首屏；空闲时再补，用户碰到桌宠前基本已就绪
  const idleTimer = window.setTimeout(() => {
    if (destroyed) return;
    for (const file of new Set(Object.values(FILE_BY_ACTION))) {
      if (preloaded.some((img) => img.src === assetUrl(file))) continue;
      const cache = new Image();
      cache.src = assetUrl(file);
      preloaded.push(cache);
    }
  }, 2000);

  let active = 0;
  let current: PetState | null = null;
  let action: PetAction | null = null;
  let destroyed = false;

  function load(file: string): void {
    if (destroyed) return;
    const url = assetUrl(file);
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

  function setState(state: PetState): void {
    current = state;
    // 动作播到一半被状态机切走时，以状态为准：动作让位，避免两套 keyframes 打架
    action = null;
    element.removeAttribute('data-action');
    load(FILE_BY_STATE[state]);
  }

  function playAction(next: PetAction | null): void {
    if (destroyed) return;
    if (!next) {
      if (!action) return;
      action = null;
      element.removeAttribute('data-action');
      if (current) load(FILE_BY_STATE[current]);
      return;
    }
    action = next;
    // 同一动作连续触发时属性值没变，CSS 动画不会重播；先摘再挂并强制一次回流
    element.removeAttribute('data-action');
    void element.offsetWidth;
    element.setAttribute('data-action', next);
    load(FILE_BY_ACTION[next]);
  }

  load(FILE_BY_STATE.idle);
  current = 'idle';

  return {
    element,
    setState,
    playAction,
    currentState: () => current,
    currentAction: () => action,
    destroy() {
      destroyed = true;
      window.clearTimeout(idleTimer);
      preloaded.forEach((cache) => {
        cache.src = '';
      });
      preloaded.length = 0;
      element.remove();
    },
  };
}
