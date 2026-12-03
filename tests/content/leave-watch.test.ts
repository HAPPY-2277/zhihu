/**
 * attachLeaveWatch 的单测：只验「什么时候算离开」这条判定，
 * 不碰真实浏览器事件（页面实测另算）。用最小假 window/doc，避免为几个监听引 jsdom env。
 */
import { describe, expect, it } from 'vitest';
import { attachLeaveWatch } from '../../src/content/leave-watch';

interface Harness {
  win: Window;
  doc: Document;
  signal: AbortSignal;
  fire(type: 'blur' | 'focus'): void;
  setFocus(focused: boolean): void;
  hide(): void;
  show(): void;
  leaveCalls(): number;
  returnCalls(): number;
}

function harness(): Harness {
  const winListeners = new Map<string, Array<() => void>>();
  const docListeners = new Map<string, Array<() => void>>();
  let focused = true;
  let visibility: 'visible' | 'hidden' = 'visible';
  let leaves = 0;
  let returns = 0;

  const add = (store: Map<string, Array<() => void>>) => (type: string, handler: () => void) => {
    const list = store.get(type) ?? [];
    list.push(handler);
    store.set(type, list);
  };

  const win = {
    addEventListener: add(winListeners),
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) as unknown as number,
    clearTimeout: (id: number) => clearTimeout(id),
  } as unknown as Window;

  const doc = {
    addEventListener: add(docListeners),
    get visibilityState() {
      return visibility;
    },
    hasFocus: () => focused,
  } as unknown as Document;

  const controller = new AbortController();

  return {
    win,
    doc,
    signal: controller.signal,
    fire(type) {
      focused = type === 'focus';
      for (const handler of winListeners.get(type) ?? []) handler();
    },
    setFocus(value) {
      focused = value;
    },
    // 切标签页：只有 visibilitychange，window 不失焦
    hide() {
      visibility = 'hidden';
      for (const handler of docListeners.get('visibilitychange') ?? []) handler();
    },
    show() {
      visibility = 'visible';
      for (const handler of docListeners.get('visibilitychange') ?? []) handler();
    },
    leaveCalls: () => leaves,
    returnCalls: () => returns,
  };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('离开判定', () => {
  it('失焦且延时到点仍在页面外 → 判定为离开，只回调一次', async () => {
    const counts = { leave: 0, back: 0 };
    const h = harness();
    attachLeaveWatch({
      win: h.win,
      doc: h.doc,
      signal: h.signal,
      delayMs: 15,
      onLeave: () => {
        counts.leave += 1;
      },
      onReturn: () => {
        counts.back += 1;
      },
    });

    h.fire('blur');
    await wait(50);
    expect(counts.leave).toBe(1);

    // 同一次离开里再失焦一次不重复判定
    h.fire('blur');
    await wait(40);
    expect(counts.leave).toBe(1);

    h.fire('focus');
    expect(counts.back).toBe(1);
  });

  it('延时未到就回来 → 不回调', async () => {
    const counts = { leave: 0 };
    const h = harness();
    attachLeaveWatch({
      win: h.win,
      doc: h.doc,
      signal: h.signal,
      delayMs: 60,
      onLeave: () => {
        counts.leave += 1;
      },
    });

    h.fire('blur');
    await wait(10);
    h.fire('focus');
    await wait(80);
    expect(counts.leave).toBe(0);
  });

  it('切标签页（hidden）也算离开', async () => {
    const counts = { leave: 0 };
    const h = harness();
    attachLeaveWatch({
      win: h.win,
      doc: h.doc,
      signal: h.signal,
      delayMs: 10,
      onLeave: () => {
        counts.leave += 1;
      },
    });

    h.hide();
    await wait(40);
    expect(counts.leave).toBe(1);
  });

  it('切走又切回时若仍无焦点，不判离开', async () => {
    const counts = { leave: 0 };
    const h = harness();
    attachLeaveWatch({
      win: h.win,
      doc: h.doc,
      signal: h.signal,
      delayMs: 40,
      onLeave: () => {
        counts.leave += 1;
      },
    });

    h.setFocus(false);
    h.hide();
    h.show();
    await wait(80);
    expect(counts.leave).toBe(0);
  });

  it('shouldArm 说「别算」时（自家面板造成的失焦）不判定', async () => {
    const counts = { leave: 0 };
    const h = harness();
    attachLeaveWatch({
      win: h.win,
      doc: h.doc,
      signal: h.signal,
      delayMs: 10,
      shouldArm: () => false,
      onLeave: () => {
        counts.leave += 1;
      },
    });

    h.fire('blur');
    await wait(40);
    expect(counts.leave).toBe(0);
  });

  it('abort 后定时器被撤，不再回调', async () => {
    const counts = { leave: 0 };
    const h = harness();
    const controller = new AbortController();
    attachLeaveWatch({
      win: h.win,
      doc: h.doc,
      signal: controller.signal,
      delayMs: 30,
      onLeave: () => {
        counts.leave += 1;
      },
    });

    h.fire('blur');
    controller.abort();
    await wait(70);
    expect(counts.leave).toBe(0);
  });
});
