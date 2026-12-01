// 无状态转发：知乎站内 SPA 跳转通知 + 引子代理请求（E11：不存任何状态）。
import {
  MSG_HOOK_REQUEST,
  MSG_NAVIGATION,
  type HookRequest,
  type HookRequestResponse,
  type NavigationNotice,
} from '../shared/messages';
import { forwardHook, type ProxyLogLine } from './proxy';

// 只做粗筛，精确白名单由 content 侧判定（selectors.ts 的 shouldInject）。
const ZHUHU_HOSTS = new Set(['www.zhihu.com', 'zhuanlan.zhihu.com']);

chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
  if (details.frameId !== 0) return;

  let host: string;
  try {
    host = new URL(details.url).host;
  } catch {
    return;
  }
  if (!ZHUHU_HOSTS.has(host)) return;

  const notice: NavigationNotice = { type: MSG_NAVIGATION, url: details.url };
  // 没有 content script 的标签页会 reject；吞掉即可，避免未处理的 lastError。
  chrome.tabs.sendMessage(details.tabId, notice, () => {
    void chrome.runtime.lastError;
  });
});

function logProxy(line: ProxyLogLine): void {
  // 只打计数与状态：正文、标题、段落一律不进日志（§0.7）
  console.info('[zhpet-proxy]', line);
}

chrome.runtime.onMessage.addListener(
  (message: unknown, _sender, sendResponse: (response?: HookRequestResponse) => void) => {
    const request = message as Partial<HookRequest> | null;
    if (request?.type !== MSG_HOOK_REQUEST) return false;
    if (!request.endpoint || !request.action || !request.payload) {
      sendResponse({ ok: false, reason: 'bad-endpoint' });
      return false;
    }

    // 异步响应：返回 true 保持消息端口打开，否则 sendResponse 会被丢弃
    void forwardHook({
      endpoint: request.endpoint,
      action: request.action,
      payload: request.payload,
      log: logProxy,
    }).then(sendResponse);
    return true;
  },
);
