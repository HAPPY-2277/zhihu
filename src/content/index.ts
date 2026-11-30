// 注入入口与 SPA 生命周期。E03 幂等、E04 主信号 + 轮询兜底。
import { HOST_ID, mountHost, type HostHandle } from './host';
import { createReader } from './reader';
import { shouldInject } from './selectors';
import {
  MSG_GET_STATE,
  MSG_NAVIGATION,
  type GetStateResponse,
} from '../shared/messages';
import type { ReaderHandle } from '../shared/types';

declare global {
  interface Window {
    __zhpetPageLoaded?: boolean;
  }
}

const POLL_INTERVAL_MS = 200;

interface PageInstance {
  url: string;
  /** 正文不足（1-9）时不挂宿主，只留 reader 供 popup 说明原因 */
  host: HostHandle | null;
  controller: AbortController;
  reader: ReaderHandle | null;
}

let current: PageInstance | null = null;

function mount(url: string): void {
  // E03：重复执行直接退出，保证宿主恒为 1。
  if (document.getElementById(HOST_ID)) return;

  const controller = new AbortController();
  const instance: PageInstance = { url, host: null, controller, reader: null };

  // 知乎正文异步渲染：初次判定合格就挂宿主，不合格等 reader 重试解析到合格再挂（1-3、1-9）
  instance.reader = createReader({
    doc: document,
    signal: controller.signal,
    onUpdate: (snapshot) => {
      if (snapshot.eligible && !instance.host) instance.host = mountHost();
    },
  });
  if (instance.reader.getSnapshot().eligible && !instance.host) instance.host = mountHost();

  current = instance;
}

function unmount(): void {
  if (!current) return;
  current.controller.abort();
  current.host?.destroy();
  current = null;
}

function reconcile(): void {
  const url = location.href;

  if (!shouldInject(url)) {
    unmount();
    return;
  }

  if (current?.url === url) return;
  unmount();
  mount(url);
}

function getState(): GetStateResponse {
  if (!current?.reader) {
    return { ok: false, reason: shouldInject(location.href) ? 'not-ready' : 'unsupported' };
  }
  const snapshot = current.reader.getSnapshot();
  if (!snapshot.eligible) return { ok: false, reason: snapshot.reason ?? 'short' };
  return { ok: true, snapshot };
}

// 整页只注册一个消息监听：实例随 SPA 切换重建，监听器不随实例累积。
function onMessage(
  message: unknown,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (response?: GetStateResponse) => void,
): void {
  const type = (message as { type?: unknown } | null)?.type;
  if (type === MSG_NAVIGATION) {
    reconcile();
    return;
  }
  if (type === MSG_GET_STATE) {
    sendResponse(getState());
  }
}

function bootstrap(): void {
  // E03：已有宿主或本页已初始化过，直接退出。
  if (document.getElementById(HOST_ID)) return;
  if (window.__zhpetPageLoaded) return;

  window.__zhpetPageLoaded = true;
  chrome.runtime.onMessage.addListener(onMessage);
  // E04：webNavigation 为主信号（background 转发），200ms 轮询兜底；不覆写 history.pushState。
  window.setInterval(reconcile, POLL_INTERVAL_MS);
  reconcile();
}

bootstrap();
