/**
 * 点击拦截（2026-12-03 增量需求第二版）。
 *
 * 读者点文章里的链接要去看别的页面时，先别让他走：捕获阶段按住这次跳转，
 * 人还留在文章页，等小窗问完「确定要离开吗」，确认了再把目标地址放出去。
 *
 * 为什么挂在 window 的捕获阶段 + stopImmediatePropagation：知乎自己的路由也在 document 上听点击，
 * 只 preventDefault 拦不住它（它照样 pushState）。window 是捕获链上最早的一站，
 * 在这里截住，页面自己的监听就轮不到，跳转才真的停住。
 * 代价是这一次点击不会触发页面里任何别的处理——这正是「按住跳转」想要的效果。
 *
 * 只拦左键、无修饰键的普通点击：Ctrl/Cmd/Shift 点开新标签是读者的明确意图，不拦。
 */
import { HOST_ID } from './host';
import { parseLeaveTarget, type LeaveTarget } from '../shared/leave-target';

export interface LeaveIntentOptions {
  win: Window;
  doc: Document;
  signal: AbortSignal;
  /** 同步判定：这次点击要不要按住（限流、进度、开关都在里面，必须同步返回） */
  shouldHold(target: LeaveTarget): boolean;
  /** 已按住（preventDefault 已完成）：调用方负责弹窗，失败时自己把目标放出去 */
  onHold(target: LeaveTarget): void;
}

/** 鸭子类型取元素：内容脚本与单测都只依赖 closest，不依赖 DOM 原型 */
function elementOf(node: EventTarget | null | undefined): Element | null {
  const candidate = node as Element | null | undefined;
  if (candidate && typeof candidate.closest === 'function') return candidate;
  return null;
}

/** 从事件路径里找最近的可跳转锚点；桌宠宿主内部的点击不算 */
function anchorOf(event: Event): HTMLAnchorElement | null {
  for (const node of event.composedPath()) {
    const element = elementOf(node);
    if (!element) continue;
    if (element.id === HOST_ID) return null;
    const anchor = element.closest('a[href]');
    if (anchor) return anchor as HTMLAnchorElement;
  }
  return null;
}

export function attachLeaveIntent(options: LeaveIntentOptions): void {
  const { win, doc, signal, shouldHold, onHold } = options;

  // window 的捕获阶段：比页面在 document / body 上注册的任何点击处理都早
  win.addEventListener(
    'click',
    (event) => {
      const click = event as MouseEvent;
      if (click.defaultPrevented || click.button !== 0) return;
      if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return;

      const anchor = anchorOf(click);
      if (!anchor) return;

      const target = parseLeaveTarget({
        href: anchor.getAttribute('href'),
        target: anchor.getAttribute('target'),
        download: anchor.getAttribute('download'),
        currentHref: doc.location?.href ?? globalThis.location.href,
      });
      if (!target) return;
      if (!shouldHold(target)) return;

      // 先按住，再弹窗：顺序不能反，否则页面先跳走了小窗才出来
      click.preventDefault();
      click.stopImmediatePropagation();
      onHold(target);
    },
    { capture: true, signal },
  );
}
