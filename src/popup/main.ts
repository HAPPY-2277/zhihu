// popup 调试面板：只读 content 快照，250ms 轮询，关闭即停（页面卸载自然停止）。
import {
  MSG_DEBUG_STATE,
  MSG_DEMO_DEGRADE,
  MSG_DEMO_RELAY,
  MSG_DEMO_REPLAY,
  MSG_DEMO_RESET,
  MSG_DEMO_TRIGGER,
  MSG_GET_STATE,
  type DemoCommandResponse,
  type GetStateResponse,
} from '../shared/messages';
import { buildDemoPayload, DEMO_KEY } from '../dashboard/seed';
import type { PetState } from '../shared/types';

const POLL_INTERVAL_MS = 250;

function el(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing popup element: ${id}`);
  return node;
}

const statusEl = el('status');
const messageEl = el('message');
const titleEl = el('title');
const totalCharsEl = el('total-chars');
const progressEl = el('progress');
const charsPerSecEl = el('chars-per-sec');
const paragraphCountEl = el('paragraph-count');
const petStateEl = el('pet-state');
const urlEl = el('url');
const updatedEl = el('updated');

/** 六态中文名：人工点按时要能一眼对上是哪一段 GIF */
const PET_STATE_TEXT: Record<PetState, string> = {
  greet: '打招呼',
  idle: '待机',
  wander: '晃悠',
  working: '电脑',
  sleepy: '瞌睡',
  hook: '运球',
};

const REASON_TEXT: Record<string, string> = {
  unsupported: '当前页不适用：只回答页和专栏页生效。',
  short: '正文过短：有效段落 <3 或总字数 <800，按约定不注入。',
  'no-content': '没有找到正文，已降级但不显示桌宠。',
  'not-ready': '正在解析正文，稍等再看。',
};

function isGetStateResponse(value: unknown): value is GetStateResponse {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { ok?: unknown; reason?: unknown; snapshot?: unknown };
  if (candidate.ok === true) {
    return typeof candidate.snapshot === 'object' && candidate.snapshot !== null;
  }
  return candidate.ok === false && typeof candidate.reason === 'string';
}

function setStatus(text: string, state: 'ok' | 'not-ready' | 'unsupported'): void {
  statusEl.textContent = text;
  statusEl.dataset.state = state;
}

function setMessage(text: string | null): void {
  if (text) {
    messageEl.textContent = text;
    messageEl.hidden = false;
  } else {
    messageEl.textContent = '';
    messageEl.hidden = true;
  }
}

function setValues(values: {
  title?: string;
  totalChars?: number;
  progress?: number;
  charsPerSec?: number;
  paragraphCount?: number;
  pet?: PetState;
}): void {
  titleEl.textContent = values.title ?? '—';
  totalCharsEl.textContent = values.totalChars === undefined ? '—' : String(values.totalChars);
  progressEl.textContent =
    values.progress === undefined ? '—' : `${(values.progress * 100).toFixed(1)}%`;
  charsPerSecEl.textContent =
    values.charsPerSec === undefined ? '—' : `${values.charsPerSec.toFixed(1)} 字/秒`;
  paragraphCountEl.textContent =
    values.paragraphCount === undefined ? '—' : String(values.paragraphCount);
  petStateEl.textContent = values.pet ? PET_STATE_TEXT[values.pet] : '—';
}

function showUnavailable(status: string, message: string): void {
  setStatus(status, 'unsupported');
  setMessage(message);
  setValues({});
}

async function tick(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id) {
    showUnavailable('无法读取标签页', '请先打开知乎回答页或专栏页，再点开扩展。');
    return;
  }

  urlEl.textContent = tab.url ?? '（无权限读取地址）';

  let response: unknown;
  try {
    response = await chrome.tabs.sendMessage(tab.id, { type: MSG_GET_STATE });
  } catch {
    showUnavailable('当前页不适用', '内容脚本未注入：只有知乎回答页 / 专栏页会加载。');
    return;
  }

  if (!isGetStateResponse(response)) {
    showUnavailable('响应异常', 'content 返回了无法识别的数据，请查看控制台。');
    return;
  }

  if (!response.ok) {
    const state = response.reason === 'not-ready' ? 'not-ready' : 'unsupported';
    setStatus(response.reason === 'not-ready' ? '未就绪' : '不适用', state);
    setMessage(REASON_TEXT[response.reason] ?? `未注入：${response.reason}`);
    setValues({});
    updatedEl.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    return;
  }

  setStatus('运行中', 'ok');
  setMessage(null);
  setValues({
    title: response.snapshot.title,
    totalChars: response.snapshot.totalChars,
    progress: response.snapshot.progress,
    charsPerSec: response.snapshot.charsPerSec,
    paragraphCount: response.snapshot.paragraphCount,
    pet: response.pet,
  });
  updatedEl.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

/** 六态点按：只切展示态，不写 storage、不参与验收评分（2-1 人工判定） */
async function forceState(state: PetState): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: MSG_DEBUG_STATE, state });
    petStateEl.textContent = PET_STATE_TEXT[state];
  } catch {
    setMessage('内容脚本未响应：请确认当前页是知乎长文页。');
  }
}

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-state]')) {
  button.addEventListener('click', () => {
    const state = button.dataset.state as PetState | undefined;
    if (state) void forceState(state);
  });
}

// 足迹宇宙是独立扩展页：popup 只负责把入口放到手边（P4）
document.getElementById('open-dashboard')?.addEventListener('click', () => {
  void chrome.tabs.create({ url: chrome.runtime.getURL('dashboard/index.html') });
});

// ---------------------------------------------------------------------------
// 演示模式（T5-4）：一个总开关 + 四个动作。总开关写 settings.demoMode，
// 关掉即让四个按钮失效；content 侧收到 storage 变化会重建 provider 并收回演示态。
// ---------------------------------------------------------------------------

const demoBadge = document.getElementById('demo-badge');
const demoToggle = document.getElementById('demo-toggle') as HTMLInputElement | null;
const demoNote = document.getElementById('demo-note');
const demoButtons: ReadonlyArray<[string, string]> = [
  ['demo-trigger', MSG_DEMO_TRIGGER],
  ['demo-replay', MSG_DEMO_REPLAY],
  ['demo-degrade', MSG_DEMO_DEGRADE],
];

const DEMO_FAIL_TEXT: Record<string, string> = {
  'demo-off': '演示模式没开，先在下面打开总开关。',
  'no-pet': '这一页还没挂上桌宠，等正文解析完再试。',
  'not-ready': '正文还没就绪，稍等一下。',
  blocked: '被限流拦下了（单篇 ≤2 次 / 30 分钟冷却）。',
  'no-hook': '还没有可回放的引子。',
};

function setDemoNote(text: string): void {
  if (demoNote) demoNote.textContent = text;
}

function renderDemo(enabled: boolean): void {
  if (demoToggle) demoToggle.checked = enabled;
  if (demoBadge) demoBadge.hidden = !enabled;
  for (const [id] of demoButtons) {
    const button = document.getElementById(id) as HTMLButtonElement | null;
    if (button) button.disabled = !enabled;
  }
  const seedButton = document.getElementById('demo-seed') as HTMLButtonElement | null;
  if (seedButton) seedButton.disabled = !enabled;
  document.body.dataset.demo = enabled ? 'on' : 'off';
}

async function readDemoMode(): Promise<boolean> {
  try {
    const stored = await chrome.storage.local.get('settings');
    const settings = stored.settings as { demoMode?: unknown } | undefined;
    return settings?.demoMode === true;
  } catch {
    return false;
  }
}

async function writeDemoMode(enabled: boolean): Promise<void> {
  try {
    const stored = await chrome.storage.local.get('settings');
    const settings = (stored.settings as Record<string, unknown> | undefined) ?? {};
    await chrome.storage.local.set({ settings: { ...settings, demoMode: enabled } });
  } catch {
    setDemoNote('写入设置失败：存储可能已满。');
  }
  renderDemo(enabled);
}

async function sendDemo(type: string): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  // popup 以独立标签页打开时，活动标签就是它自己；此时交给 background 按 URL 找目标页
  const looksLikeZhihu = typeof tab?.url === 'string' && /^https:\/\/(www|zhuanlan)\.zhihu\.com\//.test(tab.url);
  try {
    const response = (await chrome.runtime.sendMessage({
      type: MSG_DEMO_RELAY,
      command: type,
      ...(looksLikeZhihu && tab?.id ? { tabId: tab.id } : {}),
    })) as DemoCommandResponse | undefined;
    if (!response) {
      setDemoNote('后台没有响应。');
      return;
    }
    setDemoNote(response.ok ? response.detail : (DEMO_FAIL_TEXT[response.reason] ?? `失败：${response.reason}`));
  } catch {
    setDemoNote('发不出去：请确认当前页是知乎长文页。');
  }
}

/** 灌种子：先重置本页内存态，再写 demo:footprints（真实足迹一个字节不动） */
async function seedAndReset(): Promise<void> {
  try {
    await chrome.storage.local.set({ [DEMO_KEY]: buildDemoPayload(Date.now()) });
  } catch {
    setDemoNote('灌入种子数据失败：存储可能已满。');
    return;
  }
  await sendDemo(MSG_DEMO_RESET);
  setDemoNote('已灌入 7 天演示足迹，并重置本页限流计数；真实足迹未改动。');
}

demoToggle?.addEventListener('change', () => {
  void writeDemoMode(demoToggle.checked);
});

for (const [id, type] of demoButtons) {
  document.getElementById(id)?.addEventListener('click', () => {
    void sendDemo(type);
  });
}

document.getElementById('demo-seed')?.addEventListener('click', () => {
  void seedAndReset();
});

void readDemoMode().then(renderDemo);

let busy = false;
async function safeTick(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    await tick();
  } catch {
    showUnavailable('读取失败', '无法读取当前页状态，请刷新后重试。');
  } finally {
    busy = false;
  }
}

void safeTick();
window.setInterval(() => void safeTick(), POLL_INTERVAL_MS);
