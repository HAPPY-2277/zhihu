// 气泡（plan §6 T2-4）。主气泡 ≤18 字，默认 3.5s 自动收起；超长截断而非溢出。
export type BubbleTone = 'neutral' | 'warm' | 'tired';

export const BUBBLE_MAX_CHARS = 18;
export const BUBBLE_DEFAULT_MS = 3500;

/** 纯函数：按字符（非码元）截断，避免把 emoji 切成半个 */
export function truncateBubble(text: string, max = BUBBLE_MAX_CHARS): string {
  const chars = Array.from((text ?? '').trim());
  if (chars.length <= max) return chars.join('');
  return `${chars.slice(0, max - 1).join('')}…`;
}

export interface Bubble {
  element: HTMLElement;
  /** maxChars 缺省 18（桌宠短句）；引子文案 42 字上限，调用时要显式传（plan §2.3 persona_voice） */
  show(text: string, tone?: BubbleTone, maxChars?: number): void;
  hide(): void;
  isVisible(): boolean;
  destroy(): void;
}

export function createBubble(doc: Document, autoHideMs = BUBBLE_DEFAULT_MS): Bubble {
  const element = doc.createElement('div');
  element.className = 'zhpet-bubble';
  element.setAttribute('role', 'status');
  element.setAttribute('aria-live', 'polite');
  element.hidden = true;

  let timer = 0;
  let destroyed = false;

  function hide(): void {
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
    element.hidden = true;
  }

  function show(text: string, tone: BubbleTone = 'neutral', maxChars = BUBBLE_MAX_CHARS): void {
    if (destroyed) return;
    element.textContent = truncateBubble(text, maxChars);
    element.dataset.tone = tone;
    element.hidden = false;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = 0;
      element.hidden = true;
    }, autoHideMs) as unknown as number;
  }

  return {
    element,
    show,
    hide,
    isVisible: () => !element.hidden,
    destroy() {
      destroyed = true;
      hide();
      element.remove();
    },
  };
}
