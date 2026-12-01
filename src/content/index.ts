// 注入入口与 SPA 生命周期。E03 幂等、E04 主信号 + 轮询兜底。
import { HOST_ID, mountHost, type HostHandle } from './host';
import { createReader } from './reader';
import { shouldInject } from './selectors';
import { createBubble, type Bubble } from './pet/bubble';
import { createPetView, type PetView } from './pet/gif';
import { INITIAL, tickEvent, transition, type PetEvent, type PetSnapshot, type PetState } from './pet/machine';
import { PET_CSS } from './pet/style';
import { createNotice, type NoticeHandle } from './notice';
import { patchSettings, readSettings } from './settings';
import { MSG_GET_STATE, MSG_NAVIGATION, type GetStateResponse } from '../shared/messages';
import type { AnomalyKind, ReaderHandle } from '../shared/types';

declare global {
  interface Window {
    __zhpetPageLoaded?: boolean;
  }
}

const POLL_INTERVAL_MS = 200;
/** 停滞判定与状态机 tick 的节拍；状态机本身是纯函数，时间由这里给 */
const PET_TICK_MS = 500;

// P2 只允许硬编码占位文本，MUST NOT 生成引子文案（plan §6 context_header）
const PLACEHOLDER: Record<PetState, string> = {
  greet: '我在这儿，你慢慢看',
  idle: '',
  wander: '眼睛歇会儿？',
  working: '让我琢磨琢磨',
  sleepy: '我先眯一会儿啊',
  hook: '给你留个话头',
};

const TONE: Record<PetState, 'neutral' | 'warm' | 'tired'> = {
  greet: 'warm',
  idle: 'neutral',
  wander: 'neutral',
  working: 'neutral',
  sleepy: 'tired',
  hook: 'warm',
};

interface PageInstance {
  url: string;
  /** 正文不足（1-9）时不挂宿主，只留 reader 供 popup 说明原因 */
  host: HostHandle | null;
  controller: AbortController;
  reader: ReaderHandle | null;
  pet: PetView | null;
  bubble: Bubble | null;
  notice: NoticeHandle | null;
  machine: PetSnapshot;
  tickTimer: number;
  lastProgress: number;
  lastChangeAt: number;
  lastAnomaly: AnomalyKind | null;
}

let current: PageInstance | null = null;
/** 告知卡「不再显示」状态：mount 是同步的，值在 bootstrap 里先读好 */
let noticeAcked = false;

function renderPet(instance: PageInstance): void {
  const { pet, bubble, machine } = instance;
  if (!pet || !bubble) return;
  pet.setState(machine.state);
  const text = PLACEHOLDER[machine.state];
  if (text) bubble.show(text, TONE[machine.state]);
  else bubble.hide();
}

function applyEvent(instance: PageInstance, event: PetEvent): void {
  const next = transition(instance.machine, event);
  if (next === instance.machine) return;
  instance.machine = next;
  renderPet(instance);
}

/** 把桌宠与气泡挂进宿主，并起一个 tick 定时器驱动状态机 */
function attachPet(instance: PageInstance, host: HostHandle): void {
  const style = document.createElement('style');
  style.textContent = PET_CSS;
  host.shadow.append(style);

  const stage = document.createElement('div');
  stage.className = 'zhpet-stage';

  const bubble = createBubble(document);
  const pet = createPetView(document);
  stage.append(bubble.element, pet.element);
  host.root.append(stage);

  instance.pet = pet;
  instance.bubble = bubble;
  instance.machine = INITIAL;
  instance.lastChangeAt = Date.now();
  applyEvent(instance, { type: 'enter', now: Date.now() });

  instance.tickTimer = window.setInterval(() => {
    const now = Date.now();
    applyEvent(instance, tickEvent(now, { anomaly: instance.lastAnomaly }, now - instance.lastChangeAt));
  }, PET_TICK_MS);

  if (!noticeAcked) {
    const notice = createNotice(document, {
      onAck() {
        noticeAcked = true;
        void patchSettings({ noticeAcked: true });
      },
      onDisable() {
        noticeAcked = true;
        // 「停用」是持久开关：写盘后立刻拆掉本页实例（2-9）
        void patchSettings({ petEnabled: false, noticeAcked: true });
        unmount();
      },
    });
    host.root.append(notice.element);
    instance.notice = notice;
  }
}

function mount(url: string): void {
  // E03：重复执行直接退出，保证宿主恒为 1。
  if (document.getElementById(HOST_ID)) return;

  const controller = new AbortController();
  const instance: PageInstance = {
    url,
    host: null,
    controller,
    reader: null,
    pet: null,
    bubble: null,
    notice: null,
    machine: INITIAL,
    tickTimer: 0,
    lastProgress: 0,
    lastChangeAt: 0,
    lastAnomaly: null,
  };

  // 知乎正文异步渲染：初次判定合格就挂宿主，不合格等 reader 重试解析到合格再挂（1-3、1-9）
  instance.reader = createReader({
    doc: document,
    signal: controller.signal,
    onUpdate: (snapshot) => {
      if (snapshot.progress > instance.lastProgress + 1e-6) {
        instance.lastProgress = snapshot.progress;
        instance.lastChangeAt = Date.now();
      }
      instance.lastAnomaly = snapshot.anomaly;
      if (snapshot.eligible && !instance.host) instance.host = mountHost();
      if (instance.host && !instance.pet) attachPet(instance, instance.host);
    },
  });
  if (instance.reader.getSnapshot().eligible && !instance.host) {
    instance.host = mountHost();
    attachPet(instance, instance.host);
  }

  current = instance;
}

function unmount(): void {
  const instance = current;
  if (!instance) return;
  current = null;
  if (instance.tickTimer) window.clearInterval(instance.tickTimer);
  instance.controller.abort();
  instance.notice?.destroy();
  instance.bubble?.destroy();
  instance.pet?.destroy();
  instance.host?.destroy();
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

async function bootstrap(): Promise<void> {
  // E03：已有宿主或本页已初始化过，直接退出。
  if (document.getElementById(HOST_ID)) return;
  if (window.__zhpetPageLoaded) return;
  window.__zhpetPageLoaded = true;

  const settings = await readSettings();
  // 「停用」是持久开关：关掉后不再注入（2-9）
  if (!settings.petEnabled) return;
  noticeAcked = settings.noticeAcked;

  chrome.runtime.onMessage.addListener(onMessage);
  // E04：webNavigation 为主信号（background 转发），200ms 轮询兜底；不覆写 history.pushState。
  window.setInterval(reconcile, POLL_INTERVAL_MS);
  reconcile();
}

void bootstrap();
