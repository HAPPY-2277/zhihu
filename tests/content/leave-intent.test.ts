/**
 * attachLeaveIntent 的单测：只验「什么点击会被按住」这件事。
 * 用一个最小假 doc + 假事件（带 composedPath）跑捕获阶段的处理，真实浏览器行为另算。
 */
import { describe, expect, it } from 'vitest';
import { attachLeaveIntent } from '../../src/content/leave-intent';
import type { LeaveTarget } from '../../src/shared/leave-target';

const HERE = 'https://zhuanlan.zhihu.com/p/670000000';

interface FakeAnchor {
  id: string;
  isAnchor: boolean;
  attrs: Record<string, string>;
  closest(selector: string): unknown;
  getAttribute(name: string): string | null;
}

function anchor(attrs: Record<string, string>, isAnchor = true, id = ''): FakeAnchor {
  const el: FakeAnchor = {
    id,
    isAnchor,
    attrs,
    closest: (selector: string) => (el.isAnchor && selector === 'a[href]' ? el : null),
    getAttribute: (name: string) => el.attrs[name] ?? null,
  };
  return el;
}

interface FakeClick {
  button: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
  stopped: boolean;
  composedPath(): unknown[];
  preventDefault(): void;
  stopImmediatePropagation(): void;
}

function click(path: unknown[], init: { button?: number; ctrlKey?: boolean; prevented?: boolean } = {}): FakeClick {
  const event: FakeClick = {
    button: init.button ?? 0,
    ctrlKey: init.ctrlKey ?? false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: init.prevented ?? false,
    stopped: false,
    composedPath: () => path,
    preventDefault() {
      event.defaultPrevented = true;
    },
    stopImmediatePropagation() {
      event.stopped = true;
    },
  };
  return event;
}

function setup(shouldHold = true) {
  let handler: ((event: unknown) => void) | null = null;
  const win = {
    addEventListener: (type: string, callback: (event: unknown) => void) => {
      if (type === 'click') handler = callback;
    },
  } as unknown as Window;
  const doc = {
    location: { href: HERE },
  } as unknown as Document;

  const held: LeaveTarget[] = [];
  attachLeaveIntent({
    win,
    doc,
    signal: new AbortController().signal,
    shouldHold: () => shouldHold,
    onHold: (target) => held.push(target),
  });

  const fire = (event: FakeClick): void => {
    handler?.(event);
  };
  return { fire, held };
}

describe('点击拦截', () => {
  it('普通外链：按住并交给调用方弹窗', () => {
    const { fire, held } = setup();
    const event = click([anchor({ href: 'https://example.com/a' })]);
    fire(event);
    expect(event.defaultPrevented).toBe(true);
    expect(event.stopped).toBe(true);
    expect(held).toEqual([{ url: 'https://example.com/a', newTab: false }]);
  });

  it('shouldHold 返回 false：完全不碰这次点击', () => {
    const { fire, held } = setup(false);
    const event = click([anchor({ href: 'https://example.com/a' })]);
    fire(event);
    expect(event.defaultPrevented).toBe(false);
    expect(held).toHaveLength(0);
  });

  it('Ctrl / Cmd 点开新标签是明确意图，不拦', () => {
    const { fire, held } = setup();
    const event = click([anchor({ href: 'https://example.com/a' })], { ctrlKey: true });
    fire(event);
    expect(event.defaultPrevented).toBe(false);
    expect(held).toHaveLength(0);
  });

  it('中键不拦', () => {
    const { fire, held } = setup();
    const event = click([anchor({ href: 'https://example.com/a' })], { button: 1 });
    fire(event);
    expect(held).toHaveLength(0);
  });

  it('同页锚点不拦', () => {
    const { fire, held } = setup();
    fire(click([anchor({ href: '#comments' })]));
    expect(held).toHaveLength(0);
  });

  it('桌宠宿主内部的点击直接放行', () => {
    const { fire, held } = setup();
    const inner = anchor({ href: 'https://example.com/a' });
    fire(click([anchor({ href: 'https://example.com/a' }, false, 'zhpet-host'), inner]));
    expect(held).toHaveLength(0);
  });

  it('页面已经处理过的点击不重复拦', () => {
    const { fire, held } = setup();
    const event = click([anchor({ href: 'https://example.com/a' })], { prevented: true });
    fire(event);
    expect(held).toHaveLength(0);
  });

  it('点非链接元素不拦', () => {
    const { fire, held } = setup();
    fire(click([anchor({}, false)]));
    expect(held).toHaveLength(0);
  });

  it('target=_blank 的目标带上 newTab', () => {
    const { fire, held } = setup();
    fire(click([anchor({ href: 'https://example.com/x', target: '_blank' })]));
    expect(held).toEqual([{ url: 'https://example.com/x', newTab: true }]);
  });
});
