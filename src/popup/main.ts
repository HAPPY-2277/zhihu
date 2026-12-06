// popup 调试面板：只读 content 快照，250ms 轮询，关闭即停（页面卸载自然停止）。
// 十个动作的逐个点按与自动巡演都只切展示层，不写 storage、不参与阅读驱动的评分（R03）。
// 巡演本体跑在 content 里，所以关掉面板也能接着演。
import {
  MSG_DEBUG_GUARD,
  MSG_DEBUG_LOOP,
  MSG_DEBUG_STATE,
  MSG_DEMO_DEGRADE,
  MSG_DEMO_RELAY,
  MSG_DEMO_REPLAY,
  MSG_DEMO_RESET,
  MSG_DEMO_TRIGGER,
  MSG_GET_STATE,
  type DebugGuardResponse,
  type DemoCommandResponse,
  type GetStateResponse,
} from '../shared/messages';
import { buildDemoPayload, DEMO_KEY } from '../dashboard/seed';
import { patchSettings, readSettings } from '../content/settings';
import type { PetAction, PetState } from '../shared/types';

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
const loopEl = el('loop');
const guardCountEl = el('guard-count');
const guardReasonEl = el('guard-reason');
const guardTryEl = el('guard-try') as HTMLButtonElement;
const guardToggleEl = el('guard-toggle') as HTMLButtonElement;

/** 六态中文名：人工点按时要能一眼对上是哪一段 GIF */
const PET_STATE_TEXT: Record<PetState, string> = {
  greet: '打招呼',
  idle: '待机',
  wander: '晃悠',
  working: '电脑',
  sleepy: '瞌睡',
  hook: '运球',
};

/** 守护判定的原因文案：对不上就说「未记录」，别让面板显示英文码 */
const GUARD_WHY: Record<string, string> = {
  idle: '还没判定过',
  shown: '已弹出，等你在小窗里选',
  off: '开关已关',
  busy: '已经有一扇小窗开着',
  hook: '引子正在气泡上，先让人走',
  'no-reader': '正文未就绪或不达标',
  'gave-up': '本篇已选「忍痛离开」，不再拦',
  capped: '本篇已弹满 2 次',
  cooling: '90 秒冷却中',
  progress: '进度不在 5%–95%',
  'no-teaser': '后文挑不出 12–56 字的原句',
  'send-failed': '后台没响应（重载扩展后请刷新页面）',
  'create-failed': '开窗失败，看扩展后台日志',
};

/** 四个碰撞动作；括号里是对应的鼠标落点，方便和第三节的碰撞逻辑对照 */
const PET_ACTION_TEXT: Record<PetAction, string> = {
  bounce: '蹦蹦跳跳（头）',
  tickle: '挠痒打滚（身体）',
  run: '起跑冲刺（脚）',
  wave: '招手致意（手）',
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
  action?: PetAction;
  guard?: { shown: number; gaveUp: boolean; reason?: string };
}): void {
  titleEl.textContent = values.title ?? '—';
  totalCharsEl.textContent = values.totalChars === undefined ? '—' : String(values.totalChars);
  progressEl.textContent =
    values.progress === undefined ? '—' : `${(values.progress * 100).toFixed(1)}%`;
  charsPerSecEl.textContent =
    values.charsPerSec === undefined ? '—' : `${values.charsPerSec.toFixed(1)} 字/秒`;
  paragraphCountEl.textContent =
    values.paragraphCount === undefined ? '—' : String(values.paragraphCount);
  petStateEl.textContent = values.action
    ? PET_ACTION_TEXT[values.action]
    : values.pet
      ? PET_STATE_TEXT[values.pet]
      : '—';
  guardCountEl.textContent = values.guard
    ? values.guard.gaveUp
      ? '已表态离开'
      : `${values.guard.shown} / 2`
    : '—';
  // 连 guard 字段都没有，说明页面里跑的还是旧内容脚本（没重载扩展 / 没刷新页面）
  if (!values.guard) {
    guardReasonEl.textContent = '上次判定：未上报（内容脚本是旧版？重载扩展并刷新本页）';
  } else {
    const why = values.guard.reason;
    guardReasonEl.textContent = why ? `上次判定：${GUARD_WHY[why] ?? why}` : '上次判定：—';
  }
}

function showUnavailable(status: string, message: string): void {
  setStatus(status, 'unsupported');
  setMessage(message);
  setValues({});
  setActive(null);
}

async function activeTabId(): Promise<number | null> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab?.id ?? null;
}

let loopRunning = false;

async function tick(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id) {
    showUnavailable('无法读取标签页', '请先打开知乎回答页或专栏页，再点开扩展。');
    return;
  }
  const tabId = tab.id;
  urlEl.textContent = tab.url ?? '—';

  let response: unknown;
  try {
    response = await chrome.tabs.sendMessage(tabId, { type: MSG_GET_STATE });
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
    action: response.action,
    guard: response.guard,
  });

  // 巡演由 content 驱动，面板只跟着快照点亮对应按钮
  setActive(
    response.action
      ? { kind: 'action', value: response.action }
      : response.pet
        ? { kind: 'state', value: response.pet }
        : null,
  );
  loopRunning = response.loop === true;
  renderLoopButton();
  updatedEl.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

type ProbeItem = { kind: 'state'; value: PetState } | { kind: 'action'; value: PetAction };

const probeButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('button[data-state], button[data-action]'),
);

function setActive(item: ProbeItem | null): void {
  for (const button of probeButtons) {
    const isState = button.dataset.state !== undefined;
    const active =
      item !== null &&
      (isState
        ? item.kind === 'state' && item.value === button.dataset.state
        : item.kind === 'action' && item.value === button.dataset.action);
    button.classList.toggle('is-active', active);
  }
}

/** 点按与巡演共用同一条 DEBUG_STATE 通道：六态带 state，动作带 action */
async function forceItem(item: ProbeItem): Promise<void> {
  const tabId = await activeTabId();
  if (!tabId) return;
  const message =
    item.kind === 'state'
      ? { type: MSG_DEBUG_STATE, state: item.value }
      : { type: MSG_DEBUG_STATE, action: item.value };
  try {
    await chrome.tabs.sendMessage(tabId, message);
    setActive(item);
  } catch {
    setMessage('内容脚本未响应：请确认当前页是知乎长文页。');
  }
}

function renderLoopButton(): void {
  loopEl.textContent = loopRunning ? '自动循环播放（开）' : '自动循环播放（关）';
  loopEl.setAttribute('aria-pressed', String(loopRunning));
  loopEl.classList.toggle('is-on', loopRunning);
}

async function toggleLoop(): Promise<void> {
  const tabId = await activeTabId();
  if (!tabId) return;
  try {
    const response = (await chrome.tabs.sendMessage(tabId, {
      type: MSG_DEBUG_LOOP,
      running: !loopRunning,
    })) as { ok?: boolean; running?: boolean } | undefined;
    if (response?.ok !== true) {
      setMessage('巡演没起来：请确认当前页已挂上桌宠。');
      return;
    }
    loopRunning = response.running === true;
    renderLoopButton();
  } catch {
    setMessage('内容脚本未响应：请确认当前页是知乎长文页。');
  }
}

for (const button of probeButtons) {
  button.addEventListener('click', () => {
    const state = button.dataset.state as PetState | undefined;
    const action = button.dataset.action as PetAction | undefined;
    if (state) void forceItem({ kind: 'state', value: state });
    else if (action) void forceItem({ kind: 'action', value: action });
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

loopEl.addEventListener('click', () => void toggleLoop());

/** 离开守护开关。旧配置没有这个字段，按开启处理（DEFAULT_SETTINGS 里也是 true） */
let guardOn = true;

function renderGuardToggle(): void {
  guardToggleEl.textContent = guardOn ? '离开守护（开）' : '离开守护（关）';
  guardToggleEl.setAttribute('aria-pressed', String(guardOn));
  guardToggleEl.classList.toggle('is-on', guardOn);
}

async function toggleGuard(): Promise<void> {
  guardOn = !guardOn;
  renderGuardToggle();
  // 写盘即可：content 侧在每次真正要弹之前才读，不需要立刻通知页面
  await patchSettings({ leaveGuard: guardOn });
}

const GUARD_REASON_TEXT: Record<string, string> = {
  'no-reader': '正文还没解析好，或桌宠正在说引子，稍等再试。',
  'no-teaser': '后文挑不出能当引子的原句，这次不弹（宁可不弹也不编）。',
  'busy': '已经有一扇守护小窗开着，先处理那一扇。',
  'send-failed': '没弹出来：后台未响应，稍后再试。',
};

async function tryGuard(): Promise<void> {
  const tabId = await activeTabId();
  if (!tabId) return;
  try {
    const raw: unknown = await chrome.tabs.sendMessage(tabId, { type: MSG_DEBUG_GUARD });
    const response = raw as DebugGuardResponse | undefined;
    if (response?.ok === true) {
      // 小窗会抢焦点，这个面板随之关闭，所以提示只作兜底
      setMessage('守护小窗已弹出：它一出现就会把焦点拿过去，这个面板会先关掉。');
      return;
    }
    const reason = response && response.ok === false ? response.reason : '';
    setMessage(GUARD_REASON_TEXT[reason] ?? '没弹出来：内容脚本未响应。');
  } catch {
    setMessage('内容脚本未响应：请确认当前页是知乎长文页。');
  }
}

guardTryEl.addEventListener('click', () => void tryGuard());
guardToggleEl.addEventListener('click', () => void toggleGuard());

// ---------------------------------------------------------------------------
// LLM 代理地址（2026-12-07 增量）
//
// 之前这个值只能从 DevTools 的 chrome.storage 里手写，是「邻居区一直空着 / 引子一直［演示］」
// 最常见的卡点。放一个输入框 + 探活：不带 q 的 /neighbors 会返回 400，
// 正好证明「请求到了服务端」且不消耗知乎搜索额度。
// ---------------------------------------------------------------------------
const proxyInput = document.getElementById('proxy-input') as HTMLInputElement | null;
const proxySaveEl = document.getElementById('proxy-save');
const proxyResultEl = document.getElementById('proxy-result');

const PROXY_HINT_EMPTY = '没配置时引子走本地模板，文案会标［演示］。';

function renderProxyHint(text: string): void {
  if (proxyResultEl) proxyResultEl.textContent = text;
}

/** 不带 q 探活：400 = 服务收到了；200 也认（上游刚好放行空查询）；抛错 = 证书或网络不通 */
async function probeProxy(endpoint: string): Promise<'ok' | 'unreachable'> {
  try {
    const response = await fetch(`${endpoint.replace(/\/+$/, '')}/neighbors`, { method: 'GET' });
    return response.status === 400 || response.ok ? 'ok' : 'unreachable';
  } catch {
    return 'unreachable';
  }
}

proxySaveEl?.addEventListener('click', () => {
  void (async () => {
    const raw = (proxyInput?.value ?? '').trim();
    if (!raw) {
      await patchSettings({ proxyEndpoint: undefined });
      renderProxyHint(PROXY_HINT_EMPTY);
      setMessage('已清空代理地址：引子回到本地模板。');
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      setMessage('地址不合法：要完整的 https 地址，例如 https://127.0.0.1:8443。');
      return;
    }
    // 与 background 的白名单同口径：只收 https，http 会被判 bad-endpoint
    if (parsed.protocol !== 'https:') {
      setMessage('只接受 https：扩展侧的白名单只放 https 地址。');
      return;
    }
    const endpoint = parsed.href.replace(/\/+$/, '');
    await patchSettings({ proxyEndpoint: endpoint });
    renderProxyHint('正在探活…');
    const result = await probeProxy(endpoint);
    if (result === 'ok') {
      renderProxyHint('服务可达（探活未消耗额度）。引子会走真实模型，不再标［演示］。');
      setMessage('已保存。回到知乎页再触发一次引子即可生效。');
    } else {
      renderProxyHint('连不上：确认代理在跑、证书已受信任，或地址端口是否正确。');
      setMessage('地址已保存，但探活失败：这段时间引子仍会降级为模板。');
    }
  })();
});

void readSettings().then((settings) => {
  guardOn = settings.leaveGuard !== false;
  renderGuardToggle();
  if (proxyInput) proxyInput.value = settings.proxyEndpoint ?? '';
  renderProxyHint(settings.proxyEndpoint ? '已配置。点「保存并测试」可复验连通性。' : PROXY_HINT_EMPTY);
});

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
