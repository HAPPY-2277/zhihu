// 无状态转发：知乎站内 SPA 跳转通知 + 引子代理请求 + 离开守护开窗（E11：业务状态不放 background）。
import {
  MSG_DEMO_RELAY,
  MSG_GUARD_OPEN,
  MSG_HOOK_REQUEST,
  MSG_NAVIGATION,
  MSG_NEIGHBOR_REQUEST,
  type DemoCommandResponse,
  type DemoRelayRequest,
  type GuardOpenResponse,
  type HookRequestAction,
  type HookRequestResponse,
  type NavigationNotice,
  type NeighborResponse,
} from '../shared/messages';
import type { LeaveTarget } from '../shared/leave-target';
import type { OutboundPayload } from '../shared/types';
import { openGuardWindow, readScreenHint, watchGuardWindows } from './guard';
import { forwardHook, type ProxyLogLine } from './proxy';
import { forwardNeighbors } from './neighbors';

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

const ZHIHU_TAB_PATTERNS = ['https://www.zhihu.com/*', 'https://zhuanlan.zhihu.com/*'];

/** 演示命令中转（T5-4）：优先用给定 tabId，否则找最近一个知乎长文页 */
async function relayDemoCommand(request: DemoRelayRequest): Promise<DemoCommandResponse> {
  let tabId = typeof request.tabId === 'number' ? request.tabId : undefined;
  if (tabId === undefined) {
    const tabs = await chrome.tabs.query({ url: ZHIHU_TAB_PATTERNS });
    // 多个知乎页同时开着时取最后激活的那个，行为与「我正在读的那篇」一致
    const sorted = tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
    tabId = sorted[0]?.id;
  }
  if (tabId === undefined) return { ok: false, reason: 'not-ready' };
  try {
    const response = (await chrome.tabs.sendMessage(tabId, { type: request.command })) as
      | DemoCommandResponse
      | undefined;
    return response ?? { ok: false, reason: 'no-pet' };
  } catch {
    return { ok: false, reason: 'no-pet' };
  }
}

/** 消息形状一律按 unknown 收，逐字段收窄；background 不做业务判定，只守边界 */
interface IncomingMessage {
  type?: unknown;
  teaser?: unknown;
  summary?: unknown;
  title?: unknown;
  target?: unknown;
  screen?: unknown;
  endpoint?: unknown;
  action?: unknown;
  payload?: unknown;
  query?: unknown;
  count?: unknown;
  command?: unknown;
  tabId?: unknown;
}

const HOOK_ACTIONS = new Set<string>(['tension', 'generate', 'rewrite', 'oneshot']);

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
  (
    message: unknown,
    sender,
    sendResponse: (
      response?: HookRequestResponse | NeighborResponse | DemoCommandResponse | GuardOpenResponse,
    ) => void,
  ) => {
    // 消息来自页面侧，按「不可信输入」处理：只声明用到的字段，逐个校验后再收窄。
    // 不用 HookRequest & NeighborRequest 交叉类型——两者的 type 是不同字面量，交叉后是 never。
    const request = message as IncomingMessage | null;

    // 离开守护：content 判定完才发过来，这里只开窗；sender.tab 由 content 侧带上来
    if (request?.type === MSG_GUARD_OPEN) {
      const target = isLeaveTarget(request.target) ? request.target : undefined;
      const screen = readScreenHint(request.screen);
      void openGuardWindow(sender.tab, {
        teaser: typeof request.teaser === 'string' ? request.teaser : '',
        // 预生成的总结可缺省：缺了就是「只显示原句」的旧行为，不影响开窗
        ...(typeof request.summary === 'string' ? { summary: request.summary } : {}),
        title: typeof request.title === 'string' ? request.title : '',
        ...(target ? { target } : {}),
        ...(screen ? { screen } : {}),
      }).then(sendResponse);
      return true;
    }

    if (request?.type === MSG_DEMO_RELAY) {
      if (typeof request.command !== 'string') {
        sendResponse({ ok: false, reason: 'no-pet' });
        return false;
      }
      void relayDemoCommand({
        type: MSG_DEMO_RELAY,
        command: request.command as DemoRelayRequest['command'],
        ...(typeof request.tabId === 'number' ? { tabId: request.tabId } : {}),
      }).then(sendResponse);
      return true;
    }

    if (request?.type === MSG_NEIGHBOR_REQUEST) {
      if (typeof request.endpoint !== 'string' || typeof request.query !== 'string' || !request.endpoint || !request.query) {
        sendResponse({ ok: false, reason: 'bad-endpoint' });
        return false;
      }
      void forwardNeighbors({
        endpoint: request.endpoint,
        query: request.query,
        ...(typeof request.count === 'number' ? { count: request.count } : {}),
        log: (line) => console.info('[zhpet-neighbors]', line),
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
