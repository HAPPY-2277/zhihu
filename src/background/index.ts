// 无状态转发：只把知乎站内 SPA 跳转通知给 content script，不存任何状态。
import { MSG_NAVIGATION, type NavigationNotice } from '../shared/messages';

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
