/**
 * 离开守护小窗（2026-12-03 增量需求）。
 *
 * 窗口由 background 用 chrome.windows.create 开出来，参数只走 query：
 * 文章标签页 / 窗口 id、一句原文、标题。本页不读 storage、不联网。
 *
 * 三个收尾路径：返回文章（聚焦原标签页并通知 content）／忍痛离开（通知 content 本篇不再打扰）／
 * 20s 自动收起或读者自己切回文章窗（安静关掉，不算表态）。
 */
import { MSG_GUARD_LEFT, MSG_GUARD_RETURNED } from '../shared/messages';

const AUTO_CLOSE_MS = 20_000;
/** 开窗后这段时间不判「人回来了」：小窗自己抢焦点时文章窗会失焦，误判会立刻自关 */
const FOCUS_GRACE_MS = 2_600;
const WATCH_INTERVAL_MS = 800;
const TEASER_MAX_CHARS = 96;
/** 总结上限 60：42 字文案 + ［演示］前缀，留足余量；超了截断而不是溢出 */
const SUMMARY_MAX_CHARS = 60;
const TITLE_MAX_CHARS = 20;

const params = new URLSearchParams(window.location.search);

/** 参数只认正整数；不合法返回 0，按钮降级为只关窗 */
function intParam(name: string): number {
  const raw = params.get(name);
  const value = raw === null ? Number.NaN : Number(raw);
  return Number.isInteger(value) && value > 0 ? value : 0;
}

const tabId = intParam('tab');
const windowId = intParam('win');
const teaser = (params.get('teaser') ?? '').trim();
const summary = (params.get('summary') ?? '').trim();
const title = (params.get('title') ?? '').trim();
const openedAt = Date.now();

/** 被按住的跳转目标（读者点的那条链接）。只认 http/https，别的一律当没有 */
function readableTarget(raw: string | null): string {
  if (!raw) return '';
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

const goTarget = readableTarget(params.get('go'));
const openInNewTab = params.get('newTab') === '1';

let acting = false;
let countdownTimer = 0;
let watchTimer = 0;
/**
 * 本窗是否真的拿到过焦点。Windows 的前台锁可能让新窗开在别的应用后面，
 * 这时文章窗仍是 focused，「读者回来了」的判定会误判成立、把窗秒关——
 * 实测表现就是「点了没反应」。所以只有确实聚焦过，才允许按「人回来了」自动关。
 */
let wasFocused = document.hasFocus();

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing guard element: ${id}`);
  return node as T;
}

function truncate(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return chars.join('');
  return `${chars.slice(0, max - 1).join('')}…`;
}

const petImg = el<HTMLImageElement>('pet');
const sourceEl = el('source');
const summaryEl = el('summary');
const teaserEl = el('teaser');
const countdownEl = el('countdown');
const backBtn = el<HTMLButtonElement>('back');
const leaveBtn = el<HTMLButtonElement>('leave');
// 右上角 ×：等同于「返回文章」——关掉窗就留在原文，顺手也给 content 一个回执
const closeBtn = el<HTMLButtonElement>('close');

// 官方素材随构建拷进 dist/assets，扩展页可直接取；取不到就只显示文字，不留破图
petImg.addEventListener('error', () => {
  petImg.style.visibility = 'hidden';
});
petImg.src = chrome.runtime.getURL('assets/liukanshan/打招呼_4秒_320x320_20fps_透明.gif');

sourceEl.textContent = title ? `《${truncate(title, TITLE_MAX_CHARS)}》` : '这篇文章';
// 总结是增强项：预热到了就放在原句之上，没赶上就整行隐藏——退回「只给原句」的旧行为，
// 绝不临场编一句。内容已由 background sanitize，这里只截断不改写。
if (summary) {
  summaryEl.textContent = truncate(summary, SUMMARY_MAX_CHARS);
  summaryEl.hidden = false;
}
// 文案兜底只在参数缺失时出现：正常路径一定有正文原句（没有就不开窗）
// 原句自己就带引号（对话、书名引文）时不再套一层，否则会出现「…。」」这样的双层括号
const quoted = /[「」“”"]/.test(teaser);
teaserEl.textContent = teaser
  ? quoted
    ? truncate(teaser, TEASER_MAX_CHARS)
    : `「${truncate(teaser, TEASER_MAX_CHARS)}」`
  : '「后头还有几句没摊开。」';

function stopTimers(): void {
  if (countdownTimer) {
    window.clearInterval(countdownTimer);
    countdownTimer = 0;
  }
  if (watchTimer) {
    window.clearInterval(watchTimer);
    watchTimer = 0;
  }
}

async function notify(type: string): Promise<void> {
  if (tabId === 0) return;
  try {
    await chrome.tabs.sendMessage(tabId, { type });
  } catch {
    // 文章页已关闭或刷新：通知不到就算了
  }
}

/** 返回文章：先聚焦原标签页，再关自己（关窗后焦点留在文章上） */
async function goBack(): Promise<void> {
  if (acting) return;
  acting = true;
  stopTimers();
  if (tabId !== 0 && windowId !== 0) {
    try {
      await chrome.tabs.update(tabId, { active: true });
      await chrome.windows.update(windowId, { focused: true });
    } catch {
      // 文章窗已关闭：只关自己
    }
  }
  await notify(MSG_GUARD_RETURNED);
  window.close();
}

/**
 * 忍痛离开：先告诉 content「本篇别再拦」，再把读者送到他原本要去的页面。
 * 没有目标（切窗口触发的守护）就只关窗。
 */
async function leave(): Promise<void> {
  if (acting) return;
  acting = true;
  stopTimers();
  await notify(MSG_GUARD_LEFT);
  if (goTarget) {
    try {
      if (openInNewTab) await chrome.tabs.create({ url: goTarget });
      else if (tabId !== 0) await chrome.tabs.update(tabId, { url: goTarget });
    } catch {
      // 标签页已经没了：跳不过去就只关窗，别把读者卡在空白窗口里
    }
  }
  window.close();
}

/** 安静收起：读者自己切回文章窗、或 20s 到点，不算表态 */
function closeQuietly(): void {
  if (acting) return;
  acting = true;
  stopTimers();
  window.close();
}

// 有目标时把目的地写进按钮提示：悬停能看到「点了去哪儿」
if (goTarget) {
  const host = new URL(goTarget).host;
  leaveBtn.title = `确认后前往 ${host}`;
  leaveBtn.setAttribute('aria-label', `忍痛离开，前往 ${host}`);
}

backBtn.addEventListener('click', () => void goBack());
closeBtn.addEventListener('click', () => void goBack());
leaveBtn.addEventListener('click', () => void leave());

window.addEventListener('focus', () => {
  wasFocused = true;
});

// 没抢到焦点时自救一次：隔一会儿再明确要一次前台（前台锁放行时就到前面来了）
window.setTimeout(() => {
  if (acting || wasFocused) return;
  void chrome.windows
    .getCurrent()
    .then((win) => (typeof win.id === 'number' ? chrome.windows.update(win.id, { focused: true, drawAttention: true }) : null))
    .catch(() => undefined);
}, 700);

window.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    void goBack();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    void leave();
  }
});

function startCountdown(): void {
  const startedAt = Date.now();
  const tick = (): void => {
    const left = Math.max(0, Math.ceil((AUTO_CLOSE_MS - (Date.now() - startedAt)) / 1000));
    countdownEl.textContent = left > 0 ? `${left} 秒后自动收起` : '正在收起…';
    if (left === 0) closeQuietly();
  };
  tick();
  countdownTimer = window.setInterval(tick, 500);
}

/** 读者自己点回文章标签页时安静关掉——不需要再按「返回文章」 */
async function checkReturned(): Promise<void> {
  if (acting || tabId === 0) return;
  // 从没聚焦过就谈不上「回来」，别把自己误关
  if (!wasFocused) return;
  if (Date.now() - openedAt < FOCUS_GRACE_MS) return;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab.active) return;
    const win = await chrome.windows.get(tab.windowId);
    if (win.focused) closeQuietly();
  } catch {
    // 标签页或窗口已经没了，留着这个小窗没有意义
    closeQuietly();
  }
}

startCountdown();
watchTimer = window.setInterval(() => void checkReturned(), WATCH_INTERVAL_MS);
// 焦点给整张卡片而不是按钮：否则蓝色主按钮上会压一圈焦点环，键盘 Enter/Esc 仍可用
document.querySelector<HTMLElement>('.zm')?.focus();
