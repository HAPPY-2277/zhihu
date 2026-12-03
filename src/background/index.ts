// 无状态转发：知乎站内 SPA 跳转通知 + 引子代理请求 + 离开守护开窗（E11：业务状态不放 background）。
import {
  MSG_GUARD_OPEN,
  MSG_HOOK_REQUEST,
  MSG_NAVIGATION,
  type GuardOpenResponse,
  type HookRequestAction,
  type HookRequestResponse,
  type NavigationNotice,
} from '../shared/messages';
import type { LeaveTarget } from '../shared/leave-target';
import type { OutboundPayload } from '../shared/types';
import { openGuardWindow, readScreenHint, watchGuardWindows } from './guard';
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

/** 消息形状一律按 unknown 收，逐字段收窄；background 不做业务判定，只守边界 */
interface IncomingMessage {
  type?: unknown;
  teaser?: unknown;
  title?: unknown;
  target?: unknown;
  screen?: unknown;
  endpoint?: unknown;
  action?: unknown;
  payload?: unknown;
}

const HOOK_ACTIONS = new Set<string>(['tension', 'generate', 'rewrite']);

/** 结构对不对由这里把关，内容（scheme/长度）由 guard.ts 再核一遍 */
function isLeaveTarget(value: unknown): value is LeaveTarget {
  if (typeof value !== 'object' || value === null) return false;
  const target = value as { url?: unknown; newTab?: unknown };
  return typeof target.url === 'string' && typeof target.newTab === 'boolean';
}

function isOutboundPayload(value: unknown): value is OutboundPayload {
  return typeof value === 'object' && value !== null;
}

chrome.runtime.onMessage.addListener(
  (message: unknown, sender, sendResponse: (response?: HookRequestResponse | GuardOpenResponse) => void) => {
    const request = message as IncomingMessage | null;

    // 离开守护：content 判定完才发过来，这里只开窗；sender.tab 由 content 侧带上来
    if (request?.type === MSG_GUARD_OPEN) {
      const target = isLeaveTarget(request.target) ? request.target : undefined;
      const screen = readScreenHint(request.screen);
      void openGuardWindow(sender.tab, {
        teaser: typeof request.teaser === 'string' ? request.teaser : '',
        title: typeof request.title === 'string' ? request.title : '',
        ...(target ? { target } : {}),
        ...(screen ? { screen } : {}),
      }).then(sendResponse);
      return true;
    }

    if (request?.type !== MSG_HOOK_REQUEST) return false;
    const endpoint = typeof request.endpoint === 'string' ? request.endpoint : '';
    const action = typeof request.action === 'string' && HOOK_ACTIONS.has(request.action) ? request.action : '';
    if (!endpoint || !action || !isOutboundPayload(request.payload)) {
      sendResponse({ ok: false, reason: 'bad-endpoint' });
      return false;
    }

    // 异步响应：返回 true 保持消息端口打开，否则 sendResponse 会被丢弃
    void forwardHook({
      endpoint,
      action: action as HookRequestAction,
      payload: request.payload,
      log: logProxy,
    }).then(sendResponse);
    return true;
  },
);

watchGuardWindows();
