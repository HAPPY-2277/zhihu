// 注入入口与 SPA 生命周期。E03 幂等、E04 主信号 + 轮询兜底。
import { HOST_ID, mountHost, type HostHandle } from './host';
import {
  MSG_GET_STATE,
  MSG_NAVIGATION,
  type GetStateResponse,
} from '../shared/messages';
import type { ReaderSnapshot } from '../shared/types';

declare global {
  interface Window {
    __zhpetPageLoaded?: boolean;
  }
}

const POLL_INTERVAL_MS = 200;

// 与 docs/plan.md §0.6.3 的注入白名单同源；B 的 shouldInject 合流后改为从 selectors.ts 导入。
const TARGET_URL_PATTERNS = [
  /^https:\/\/www\.zhihu\.com\/question\/\d+\/answer\/\d+/,
  /^https:\/\/zhuanlan\.zhihu\.com\/p\/\d+/,
];

interface PageInstance {
  url: string;
  host: HostHandle;
  controller: AbortController;
  // M1 合流后接入 B 的 reader：() => reader.getSnapshot()
  getSnapshot: (() => ReaderSnapshot) | null;
}

let current: PageInstance | null = null;

function isTargetPage(url: string): boolean {
  return TARGET_URL_PATTERNS.some((pattern) => pattern.test(url));
}

function mount(url: string): void {
  // E03：重复执行直接退出，保证宿主恒为 1。
  if (document.getElementById(HOST_ID)) return;

  const controller = new AbortController();
  const host = mountHost();

  // TODO(M1)：import { createReader } from './reader' 后在此创建，
  // 并把 getSnapshot 指向 reader.getSnapshot；卸载时 controller.abort() 会一并断开 observer。
  current = { url, host, controller, getSnapshot: null };
}

function unmount(): void {
  if (!current) return;
  current.controller.abort();
  current.host.destroy();
  current = null;
}

function reconcile(): void {
  const url = location.href;

  if (!isTargetPage(url)) {
    unmount();
    return;
  }

  if (current?.url === url) return;
  unmount();
  mount(url);
}

function getState(): GetStateResponse {
  if (!current) {
    return { ok: false, reason: isTargetPage(location.href) ? 'not-ready' : 'unsupported' };
  }
  if (!current.getSnapshot) {
    return { ok: false, reason: 'not-ready' };
  }
  return { ok: true, snapshot: current.getSnapshot() };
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
