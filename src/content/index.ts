// 注入入口与 SPA 生命周期。E03 幂等、E04 主信号 + 轮询兜底。
import { HOST_ID, mountHost, type HostHandle } from './host';
import { createReader } from './reader';
import { shouldInject } from './selectors';
import { createBubble, type Bubble } from './pet/bubble';
import { applyPosition, attachDrag, clampPosition, DEFAULT_POSITION, type DragHandle } from './pet/drag';
import { createPetView, type PetView } from './pet/gif';
import { INITIAL, MIN_DWELL_MS, PET_STATES, tickEvent, transition, type PetEvent, type PetSnapshot, type PetState } from './pet/machine';
import { PET_CSS } from './pet/style';
import { createNotice, type NoticeHandle } from './notice';
import { patchSettings, readSessionId, readSettings } from './settings';
import { attachIntent } from './intent-dom';
import { createHookPipeline, type HookPipeline } from './hook';
import { createPersistentHookCache } from './hook-cache';
import {
  createHookLimitStore,
  EMPTY_LIMIT_STATE,
  evaluateHookLimit,
  recordHookShown,
  type HookLimitState,
  type HookLimitStore,
} from './limits';
import { chromeLocalArea } from '../shared/storage';
import { createFootprintStore, type FootprintStore } from '../shared/footprint-store';
import { createSessionTracker, type SessionTrackerHandle } from './session-tracker';
import { createMockProvider, createProxyProvider, type HookProvider } from './hook-provider';
import { HOOK_MAX_CHARS } from '../shared/deterministic';
import { contentIdFromUrl } from '../shared/content-id';
import {
  MSG_DEBUG_STATE,
  MSG_GET_STATE,
  MSG_NAVIGATION,
  type DebugStateResponse,
  type GetStateResponse,
} from '../shared/messages';
import type { AnomalyKind, HookSource, PetPosition, ReaderHandle } from '../shared/types';

declare global {
  interface Window {
    __zhpetPageLoaded?: boolean;
  }
}

const POLL_INTERVAL_MS = 200;
/** 停滞判定与状态机 tick 的节拍；状态机本身是纯函数，时间由这里给 */
const PET_TICK_MS = 500;
/** 阅读会话的中间落盘间隔：与契约 §3.2「5s 批量 flush」对齐，整页导航时最多丢一个周期 */
const SESSION_CHECKPOINT_MS = 5_000;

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
  drag: DragHandle | null;
  petPosition: PetPosition;
  machine: PetSnapshot;
  tickTimer: number;
  lastProgress: number;
  lastChangeAt: number;
  lastAnomaly: AnomalyKind | null;
  /** 调试面板点按后的静默期：到期前不让 tick 把状态抢回去（2-1 人工逐个观察） */
  debugHoldUntil: number;
  /** 内容哈希（T3-3 起用于缓存 key 与出站载荷）；异步算，页面实例内只算一次 */
  contentId: Promise<string>;
  /** 同页只允许一条流水线在跑：意图可能连续触发，串起来会重复计次 */
  generating: boolean;
  /** 最近一次展示的引子，供调试面板与机器取数读取（不含正文段落） */
  lastHook: { text: string; source: HookSource; cached: boolean } | null;
  /** 引子挂起后的回落定时器（machine 的 hook 态等 hook-close 才收） */
  hookTimer: number;
  /** 等 GIF 最短驻留结束后再切 hook 态的定时器 */
  hookShowTimer: number;
  /** 阅读会话采集（T4-1）：只记停留与进度，不落正文 */
  tracker: SessionTrackerHandle | null;
  /** 会话中间落盘的定时器（15s 一次），unmount 时清掉 */
  checkpointTimer: number;
}

let current: PageInstance | null = null;
/** 告知卡「不再显示」状态：mount 是同步的，值在 bootstrap 里先读好 */
let noticeAcked = false;
/** 拖拽位置：同上，bootstrap 读盘后由每个实例复用 */
let savedPosition: PetPosition = DEFAULT_POSITION;
/**
 * 本页已「停用」。只在内存里，不读盘：reconcile 每 200ms 跑一次，
 * 若不拦住，unmount 之后下一轮立刻重新 mount，用户点了停用桌宠又冒出来（2-9）。
 */
let disabledForPage = false;
/** 引子流水线：整页一个（缓存跨实例复用），provider 在 bootstrap 时按配置选定 */
let pipeline: HookPipeline | null = null;
/** T3-6：缓存落盘后跨页复用；bootstrap 时水合，未水合前不触发引子 */
let hookCache: ReturnType<typeof createPersistentHookCache> | null = null;
/** T3-9：限流状态在内存里同步判定，展示后异步落盘（R02） */
let hookLimitStore: HookLimitStore | null = null;
let limitState: HookLimitState = EMPTY_LIMIT_STATE;
/** T4-2：足迹攒批写盘；启动时清 14 天前的 key */
let footprintStore: FootprintStore | null = null;

function renderPet(instance: PageInstance): void {
  const { pet, bubble, machine } = instance;
  if (!pet || !bubble) return;
  pet.setState(machine.state);
  // 有引子就优先上屏（≤42 字）：GIF 还在 working 态（最短驻留 1.5s）时文案就该出现，
  // 否则会被 working 的占位文本盖掉——实测就是这么发现气泡里一直是「让我琢磨琢磨」的
  if (instance.lastHook && (machine.state === 'hook' || machine.state === 'working')) {
    bubble.show(instance.lastHook.text, 'warm', HOOK_MAX_CHARS);
    return;
  }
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

/**
 * 一次引子生成（T3-3）。由离开意图触发，跑七步流水线，把结果挂到气泡上。
 * 失败与降级都不在这里判：流水线保证「要么有文案，要么明确没有」，这里只负责展示。
 */
async function fireHook(instance: PageInstance): Promise<void> {
  if (!pipeline || !hookCache || instance.generating) return;
  const snapshot = instance.reader?.getSnapshot();
  if (!snapshot?.eligible) return;

  const paragraphs = instance.reader?.getParagraphs?.() ?? [];
  if (paragraphs.length === 0) return;

  instance.generating = true;
  const hookStartedAt = Date.now();
  try {
    const contentId = await instance.contentId;
    // R02：单篇第 3 次与全局 30 分钟冷却 MUST 拦在生成前，省额度也不打扰
    const decision = evaluateHookLimit(limitState, contentId, hookStartedAt);
    if (!decision.allowed) {
      if (instance.host) {
        instance.host.element.dataset.hookBlocked = decision.reason;
        instance.host.element.dataset.hookCount = String(decision.count);
      }
      console.debug('[zhpet-hook] blocked', decision.reason, `count=${decision.count}`);
      return;
    }
    if (instance.host) instance.host.element.dataset.hookBlocked = '';

    applyEvent(instance, { type: 'hook-start', now: hookStartedAt });
    const result = await pipeline.run({
      contentId,
      title: snapshot.title,
      progress: snapshot.progress,
      paragraphs,
    });
    const hook = result.hooks[0];
    if (!hook || !instance.bubble) return;

    instance.lastHook = { text: hook.text, source: result.source, cached: result.cached };
    // 真正上屏后才记账：降级到保底也算展示，它同样占用了「这条线索还没说完」的位置
    limitState = recordHookShown(limitState, contentId, Date.now());
    void hookLimitStore?.save(limitState);
    // 机器取数用：data 属性暴露来源与降级原因，主世界可读，不进正文
    if (instance.host) {
      instance.host.element.dataset.hookSource = result.source;
      instance.host.element.dataset.hookDegrade = result.degrade ?? '';
      instance.host.element.dataset.hookCached = String(result.cached);
      instance.host.element.dataset.hookWindowTo = String(result.window.to);
      // 每步耗时（只含步骤名与毫秒数），机器取数时直接读，不用翻控制台
      instance.host.element.dataset.hookSteps = result.steps.map((step) => `${step.step}${step.ok ? '' : '!'}:${step.ms}`).join(',');
    }
    // 先上屏：GIF 有 1.5s 最短驻留（E06），等状态机切到 hook 再显示会白白晚 1.5s
    renderPet(instance);

    const wait = Math.max(0, MIN_DWELL_MS + 30 - (Date.now() - hookStartedAt));
    instance.hookShowTimer = window.setTimeout(() => {
      instance.hookShowTimer = 0;
      applyEvent(instance, { type: 'hook-shown', now: Date.now() });
    }, wait);

    // 气泡 3.5s 收起，桌宠多留一会儿再回 idle：状态机里 hook 态不会自己退出
    instance.hookTimer = window.setTimeout(() => {
      instance.hookTimer = 0;
      instance.lastHook = null;
      applyEvent(instance, { type: 'hook-close', now: Date.now() });
    }, 6000);
  } finally {
    instance.generating = false;
  }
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

  // 位置：先落盘值，再允许拖动（2-4）
  instance.petPosition = clampPosition(savedPosition, {
    width: window.innerWidth,
    height: window.innerHeight,
  });
  applyPosition(host.element, instance.petPosition);
  instance.drag = attachDrag(pet.element, {
    signal: instance.controller.signal,
    getPosition: () => instance.petPosition,
    onMove(pos) {
      instance.petPosition = pos;
      applyPosition(host.element, pos);
    },
    onDrop(pos) {
      savedPosition = pos;
      void patchSettings({ petPosition: pos });
    },
  });

  applyEvent(instance, { type: 'enter', now: Date.now() });

  instance.tickTimer = window.setInterval(() => {
    const now = Date.now();
    // 调试静默期内冻结迁移，否则刚点出来的态 0.5s 就被 tick 抢走，人工没法逐个看
    if (now < instance.debugHoldUntil) return;
    applyEvent(instance, tickEvent(now, { anomaly: instance.lastAnomaly }, now - instance.lastChangeAt, instance.generating));
  }, PET_TICK_MS);

  if (!noticeAcked) {
    const notice = createNotice(document, {
      onAck() {
        noticeAcked = true;
        void patchSettings({ noticeAcked: true });
      },
      onDisable() {
        noticeAcked = true;
        disabledForPage = true;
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
    drag: null,
    petPosition: DEFAULT_POSITION,
    machine: INITIAL,
    tickTimer: 0,
    lastProgress: 0,
    lastChangeAt: 0,
    lastAnomaly: null,
    debugHoldUntil: 0,
    contentId: contentIdFromUrl(url),
    generating: false,
    lastHook: null,
    hookTimer: 0,
    hookShowTimer: 0,
    tracker: null,
    checkpointTimer: 0,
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
      // 机器取数用：进度与「是否已开始采集」写在宿主 dataset 上，页面可见、不进正文
      if (instance.host) {
        instance.host.element.dataset.progress = snapshot.progress.toFixed(3);
        instance.host.element.dataset.eligible = String(snapshot.eligible);
      }
      if (snapshot.eligible) {
        // 会话在「正文合格」后才开始：不合格的页面不该留下足迹
        if (!instance.tracker) {
          const tracker = createSessionTracker({
            onEnd: (session) => footprintStore?.record(session),
          });
          instance.tracker = tracker;
          if (instance.host) instance.host.element.dataset.tracked = '1';
          void instance.contentId.then((contentId) => {
            tracker.start({
              contentId,
              title: snapshot.title,
              section: instance.reader?.getSection?.() ?? '未分区',
              paragraphCount: snapshot.paragraphCount,
            });
            tracker.update({ progress: snapshot.progress, paragraphCount: snapshot.paragraphCount });
          });
        } else {
          instance.tracker.update({ progress: snapshot.progress, paragraphCount: snapshot.paragraphCount });
        }
      }
      if (snapshot.eligible && !instance.host) instance.host = mountHost();
      if (instance.host && instance.tracker) instance.host.element.dataset.tracked = '1';
      if (instance.host && !instance.pet) attachPet(instance, instance.host);
    },
  });
  if (instance.reader.getSnapshot().eligible && !instance.host) {
    instance.host = mountHost();
    attachPet(instance, instance.host);
  }

  // 意图检测一创建就挂上：即使正文还在异步渲染（不合格），等 reader 转合格后 fireHook 自会返回
  attachIntent({
    win: window,
    doc: document,
    signal: controller.signal,
    onTrigger: () => {
      void fireHook(instance);
    },
  });

  // 关页 / 进 bfcache 前把停留落一段：只靠 unmount 会丢掉最后一段（4-1 的停留偏差）
  window.addEventListener(
    'pagehide',
    () => {
      instance.tracker?.checkpoint();
      void footprintStore?.flush();
    },
    { signal: controller.signal },
  );
  // 长文阅读中途也落一次：崩溃或强杀进程时，最多只丢一个周期，而不是整篇
  instance.checkpointTimer = window.setInterval(() => {
    instance.tracker?.checkpoint();
    void footprintStore?.flush();
  }, SESSION_CHECKPOINT_MS);
  // 切标签页 / 关窗前立刻落一次：pagehide 的异步写入在整页导航时可能被中断
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState !== 'hidden') return;
      instance.tracker?.checkpoint();
      void footprintStore?.flush();
    },
    { signal: controller.signal },
  );

  current = instance;
}

function unmount(): void {
  const instance = current;
  if (!instance) return;
  current = null;
  // 先收会话再拆实例：end 里要读 reader 已算好的进度，顺序反了会丢最后一段停留
  instance.tracker?.end();
  instance.tracker = null;
  if (instance.tickTimer) window.clearInterval(instance.tickTimer);
  if (instance.checkpointTimer) window.clearInterval(instance.checkpointTimer);
  if (instance.hookTimer) window.clearTimeout(instance.hookTimer);
  if (instance.hookShowTimer) window.clearTimeout(instance.hookShowTimer);
  instance.controller.abort();
  instance.drag?.destroy();
  instance.notice?.destroy();
  instance.bubble?.destroy();
  instance.pet?.destroy();
  instance.host?.destroy();
}

function reconcile(): void {
  const url = location.href;

  if (disabledForPage) {
    unmount();
    return;
  }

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
  const pet = current.pet?.currentState() ?? undefined;
  const hook = current.lastHook ?? undefined;
  return { ok: true, snapshot, ...(pet ? { pet } : {}), ...(hook ? { hook } : {}) };
}

/** 六态点按（2-1）：直接落到目标态并冻结 tick 一段时间，人工逐个看 GIF 与气泡 */
function forceState(state: PetState): DebugStateResponse {
  const instance = current;
  if (!instance?.pet) return { ok: false, reason: 'no-pet' };
  const now = Date.now();
  instance.machine = { state, since: now };
  instance.debugHoldUntil = now + 15000;
  renderPet(instance);
  return { ok: true, pet: state };
}

// 整页只注册一个消息监听：实例随 SPA 切换重建，监听器不随实例累积。
function onMessage(
  message: unknown,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (response?: GetStateResponse | DebugStateResponse) => void,
): void {
  const payload = message as { type?: unknown; state?: unknown } | null;
  if (payload?.type === MSG_NAVIGATION) {
    reconcile();
    return;
  }
  if (payload?.type === MSG_GET_STATE) {
    sendResponse(getState());
    return;
  }
  if (payload?.type === MSG_DEBUG_STATE) {
    const state = payload.state as PetState;
    sendResponse(PET_STATES.includes(state) ? forceState(state) : { ok: false, reason: 'no-pet' });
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
  savedPosition = settings.petPosition ?? DEFAULT_POSITION;

  // T3-6：先把盘上缓存水合进内存，运行时命中走同步路径、不碰异步存储（≤200ms）
  const cache = createPersistentHookCache({ area: chromeLocalArea() });
  const hydration = await cache.hydrate();
  hookCache = cache;
  // T3-9：限流状态从盘上恢复；读失败按空状态处理，宁可少出一条也不越红线
  hookLimitStore = createHookLimitStore(chromeLocalArea());
  limitState = await hookLimitStore.load();
  console.debug('[zhpet] hook cache', `loaded=${hydration.loaded}`, `pruned=${hydration.pruned}`);

  // 未配置代理（或演示模式）走本地 mock：不联网、不花额度，产物标记为 template（R06）
  let provider: HookProvider;
  if (settings.demoMode || !settings.proxyEndpoint) {
    provider = createMockProvider();
    console.info('[zhpet] 未配置代理或处于演示模式，引子由本地模板产出（source=template）');
  } else {
    provider = createProxyProvider({ endpoint: settings.proxyEndpoint, sessionId: await readSessionId() });
  }
  // T4-2：足迹写盘层与 14 天清理；pagehide 强制 flush，避免关页丢最后一批
  const area = chromeLocalArea();
  if (area) {
    footprintStore = createFootprintStore({ area });
    void footprintStore.prune().then((pruned) => {
      if (pruned.length > 0) console.debug('[zhpet] 清理过期足迹', pruned.length, '个 key');
    });
    window.addEventListener(
      'pagehide',
      () => {
        void footprintStore?.flush();
      },
      { once: true },
    );
  }

  pipeline = createHookPipeline({
    provider,
    cache,
    log: (entry) => {
      // 只记步骤、耗时与计数；正文与文案不进日志（§0.7）
      if (!entry.ok || entry.step === 'cache') console.debug('[zhpet-hook]', entry.step, `${entry.ms}ms`, entry.note ?? '');
    },
  });

  chrome.runtime.onMessage.addListener(onMessage);
  // E04：webNavigation 为主信号（background 转发），200ms 轮询兜底；不覆写 history.pushState。
  window.setInterval(reconcile, POLL_INTERVAL_MS);
  reconcile();
}

void bootstrap();
