/**
 * 离开守护开窗（2026-12-03 增量需求）。
 *
 * background 不做业务判定：判定在 content（leave-guard.ts），这里只负责「把窗口开出来」。
 * 「有没有已经开着的守护窗」是唯一需要记的东西，按 E11 放在 storage.session 而非内存：
 * service worker 随时可能被回收，内存里的 id 一丢就会叠第二扇窗。
 */
import type { GuardOpenRequest, GuardOpenResponse } from '../shared/messages';

const GUARD_PAGE = 'guard/index.html';
const GUARD_WIDTH = 400;
const GUARD_HEIGHT = 348;
/** 离文章窗口顶部 72px：不压住标题栏，也不落到底部输入区 */
const GUARD_TOP_OFFSET = 72;
const OPEN_KEY = 'guardOpenWindow';

export function guardPageUrl(): string {
  return chrome.runtime.getURL(GUARD_PAGE);
}

/** 只保留可打印字符并截断：query 里塞进来的东西一律当不可信输入 */
function sanitize(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return '';
  const flat = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const chars = Array.from(flat);
  return chars.length <= max ? chars.join('') : chars.slice(0, max).join('');
}

/** storage 里记的窗口还在就返回 id；窗口已被关掉则顺手清掉这条记录 */
async function readOpenWindow(): Promise<number | null> {
  try {
    const stored = await chrome.storage.session.get(OPEN_KEY);
    const value = stored[OPEN_KEY];
    if (typeof value !== 'number') return null;
    const win = await chrome.windows.get(value);
    return win.id ?? null;
  } catch {
    return null;
  }
}

async function remember(windowId: number): Promise<void> {
  try {
    await chrome.storage.session.set({ [OPEN_KEY]: windowId });
  } catch {
    // session 存不了不影响开窗，只是下次可能多开一扇；content 侧还有 90s 冷却兜底
  }
}

async function forget(windowId: number): Promise<void> {
  try {
    const stored = await chrome.storage.session.get(OPEN_KEY);
    if (stored[OPEN_KEY] === windowId) await chrome.storage.session.remove(OPEN_KEY);
  } catch {
    // 读不到就当已经清过了
  }
}

/** 窗口跟着文章窗口走：横向居中、靠上，读者一眼能看见又不挡正文中段 */
function placeOver(target: chrome.windows.Window | null): { left?: number; top?: number } {
  if (!target || typeof target.left !== 'number' || typeof target.top !== 'number' || typeof target.width !== 'number') {
    return {};
  }
  return {
    left: Math.max(0, Math.round(target.left + (target.width - GUARD_WIDTH) / 2)),
    top: Math.max(0, Math.round(target.top + GUARD_TOP_OFFSET)),
  };
}

/** 跳转目标只认 http/https：小窗那边会拿它去导航，别的 scheme 一律丢掉 */
function safeTargetUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  if (raw.length === 0 || raw.length > 2048) return '';
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

export async function openGuardWindow(
  tab: chrome.tabs.Tab | undefined,
  request: Pick<GuardOpenRequest, 'teaser' | 'title' | 'target'>,
): Promise<GuardOpenResponse> {
  const tabId = tab?.id;
  const windowId = tab?.windowId;
  if (typeof tabId !== 'number' || typeof windowId !== 'number') return { ok: false, reason: 'no-tab' };

  const existing = await readOpenWindow();
  if (existing !== null) {
    // 已经开着一扇：把它提到前面，不叠第二扇
    try {
      await chrome.windows.update(existing, { focused: true, drawAttention: true });
    } catch {
      // 已经关掉但记录还在：继续往下开新的
    }
    return { ok: false, reason: 'busy' };
  }

  const teaser = sanitize(request.teaser, 90);
  if (!teaser) return { ok: false, reason: 'create-failed' };
  const title = sanitize(request.title, 60);

  let target: chrome.windows.Window | null = null;
  try {
    target = await chrome.windows.get(windowId);
  } catch {
    target = null;
  }

  // 被按住的跳转目标随 URL 带过去：小窗点「忍痛离开」时直接跳，不用再回 content 问一次
  const go = safeTargetUrl(request.target?.url);
  const goQuery = go ? `&go=${encodeURIComponent(go)}&newTab=${request.target?.newTab === true ? 1 : 0}` : '';

  const url =
    `${guardPageUrl()}?tab=${tabId}&win=${windowId}` +
    `&teaser=${encodeURIComponent(teaser)}&title=${encodeURIComponent(title)}${goQuery}`;

  try {
    const created = await chrome.windows.create({
      url,
      type: 'popup',
      width: GUARD_WIDTH,
      height: GUARD_HEIGHT,
      focused: true,
      ...placeOver(target),
    });
    if (typeof created?.id !== 'number') {
      console.warn('[zhpet-guard] windows.create 没有返回窗口 id');
      return { ok: false, reason: 'create-failed' };
    }
    await remember(created.id);
    // Windows 的前台锁可能把新窗压在其他应用后面：再明确要一次焦点（失败不算开窗失败）
    chrome.windows.update(created.id, { focused: true, drawAttention: true }).catch(() => undefined);
    return { ok: true, windowId: created.id };
  } catch (error) {
    // 开窗失败是「读者完全看不到任何反应」的唯一原因，必须留在 SW 控制台里
    console.warn('[zhpet-guard] 开窗失败', error instanceof Error ? error.message : String(error));
    return { ok: false, reason: 'create-failed' };
  }
}

/** 窗口被关掉时清掉记录，否则下一次会一直判「busy」 */
export function watchGuardWindows(): void {
  chrome.windows.onRemoved.addListener((windowId) => {
    void forget(windowId);
  });
}
