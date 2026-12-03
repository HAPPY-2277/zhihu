// 注入入口与 SPA 生命周期。E03 幂等、E04 主信号 + 轮询兜底。
import { HOST_ID, mountHost, type HostHandle } from './host';
import { createReader } from './reader';
import { shouldInject } from './selectors';
import { createBubble, type Bubble } from './pet/bubble';
import { ACTIONS, ACTION_BY_ZONE, classifyZone, isPetAction, PET_ACTIONS, type PetAction, type PetZone } from './pet/actions';
import { applyPosition, attachDrag, clampPosition, DEFAULT_POSITION, type DragHandle } from './pet/drag';
import { createPetView, type PetView } from './pet/gif';
import { INITIAL, MIN_DWELL_MS, PET_STATES, tickEvent, transition, type PetEvent, type PetSnapshot, type PetState } from './pet/machine';
import { PET_CSS } from './pet/style';
import { createNotice, type NoticeHandle } from './notice';
import { patchSettings, readSessionId, readSettings } from './settings';
import { attachIntent } from './intent-dom';
import { createHookPipeline, createMemoryHookCache, type HookPipeline } from './hook';
import { createMockProvider, createProxyProvider, type HookProvider } from './hook-provider';
import { decideGuard, isGuardOpenResponse } from './leave-guard';
import { attachLeaveIntent } from './leave-intent';
import { attachLeaveWatch } from './leave-watch';
import { HOOK_MAX_CHARS } from '../shared/deterministic';
import { pickTeaser } from '../shared/teaser';
import { contentIdFromUrl } from '../shared/content-id';
import {
  MSG_DEBUG_GUARD,
  MSG_DEBUG_LOOP,
  MSG_DEBUG_STATE,
  MSG_GET_STATE,
  MSG_GUARD_LEFT,
  MSG_GUARD_OPEN,
  MSG_GUARD_RETURNED,
  MSG_NAVIGATION,
  type DebugGuardResponse,
  type DebugLoopResponse,
  type DebugStateResponse,
  type GetStateResponse,
  type GuardOpenRequest,
  type GuardOpenResponse,
  type ScreenHint,
} from '../shared/messages';
import type { LeaveTarget } from '../shared/leave-target';
import type { AnomalyKind, HookSource, PetPosition, ReaderHandle } from '../shared/types';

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
  /** 碰撞动作的回收定时器（动作播完回六态，只有一枚，后触发的覆盖前一个） */
  actionTimer: number;
  /** 自动巡演：跑在 content 里，popup 关掉也能继续演（2-6） */
  loopTimer: number;
  loopIndex: number;
  loopRunning: boolean;
  /** 离开守护：本页弹过几次、读者是否点了「忍痛离开」、上次弹出的时刻 */
  guardShown: number;
  guardGaveUp: boolean;
  guardLastAt: number;
  /** 有一扇守护小窗开着：开着期间不再判定，免得来回弹 */
  guardOpen: boolean;
  /** 这扇窗是什么时候开的：窗被强关（X / 系统回收）时没有回执，靠它自愈 */
  guardOpenAt: number;
  /** 最近一次收到调试面板轮询的时刻：面板一开，页面必然失焦，不能把自己的面板当成「离开」 */
  lastPanelPingAt: number;
  /** 最近一次守护判定的结果（shown / 各种跳过原因），面板与 DevTools 都读它 */
  guardReason: string;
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
/**
 * 离开守护总开关。点链接要同步判断「拦不拦」，等不了异步读盘，所以启动时读一次、
 * 面板改开关时用 storage.onChanged 跟着改。
 */
let leaveGuardEnabled = true;
/** 引子流水线：整页一个（缓存跨实例复用），provider 在 bootstrap 时按配置选定 */
let pipeline: HookPipeline | null = null;
const hookCache = createMemoryHookCache();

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
  if (!pipeline || instance.generating) return;
  const snapshot = instance.reader?.getSnapshot();
  if (!snapshot?.eligible) return;

  const paragraphs = instance.reader?.getParagraphs?.() ?? [];
  if (paragraphs.length === 0) return;

  instance.generating = true;
  const hookStartedAt = Date.now();
  applyEvent(instance, { type: 'hook-start', now: hookStartedAt });
  try {
    const contentId = await instance.contentId;
    const result = await pipeline.run({
      contentId,
      title: snapshot.title,
      progress: snapshot.progress,
      paragraphs,
    });
    const hook = result.hooks[0];
    if (!hook || !instance.bubble) return;

    instance.lastHook = { text: hook.text, source: result.source, cached: result.cached };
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

/**
 * 记录一次守护判定。静的失败最难查，所以原因既进 console（过滤 zhpet-guard），
 * 也挂到宿主 data 属性与 GetStateResponse 上，面板能直接显示「这次为什么没弹」。
 */
function noteGuard(instance: PageInstance, reason: string): void {
  if (instance.guardReason === reason) return;
  instance.guardReason = reason;
  console.debug('[zhpet-guard]', reason);
  if (instance.host) instance.host.element.dataset.guardReason = reason;
}

/**
 * 读者这块屏幕的可用区域。小窗要落在屏幕正中，而 background 看不到屏幕尺寸，
 * 只有页面里能读到；availLeft/availTop 是 Chrome 的实现扩展，读不到就退回 0。
 */
function screenHint(): ScreenHint {
  const screen = window.screen;
  const withOffset = screen as Screen & { availLeft?: number; availTop?: number };
  return {
    left: withOffset.availLeft ?? 0,
    top: withOffset.availTop ?? 0,
    width: screen.availWidth,
    height: screen.availHeight,
  };
}

type GuardAttempt =
  | { ok: true }
  /** busy：已经有一扇窗在问，读者正在被问 */
  | { ok: false; reason: 'no-reader' | 'no-teaser' | 'busy' | 'send-failed' };

/**
 * 开一次守护小窗（2026-12-03 增量需求）。
 *
 * 只把「一句原文 + 标题」发给 background，正文段落不出页面（§0.7）。
 * 挑不出可引的原话就不弹：R01 宁可不说，也不编；顺带挡住「读到结尾还要拦人」。
 */
async function openGuard(
  instance: PageInstance,
  target?: LeaveTarget,
  options: { countQuota?: boolean } = {},
): Promise<GuardAttempt> {
  const snapshot = instance.reader?.getSnapshot();
  if (!snapshot?.eligible) {
    noteGuard(instance, 'no-reader');
    return { ok: false, reason: 'no-reader' };
  }
  // 引子正在气泡上或正在生成时不抢话：两条挽留在同一秒出现就成了骚扰
  if (instance.generating || instance.lastHook || instance.machine.state === 'hook') {
    noteGuard(instance, 'hook');
    return { ok: false, reason: 'no-reader' };
  }

  const paragraphs = instance.reader?.getParagraphs?.() ?? [];
  const teaser = pickTeaser(paragraphs, snapshot.progress);
  if (!teaser) {
    noteGuard(instance, 'no-teaser');
    return { ok: false, reason: 'no-teaser' };
  }

  let response: GuardOpenResponse | null = null;
  try {
    const raw: unknown = await chrome.runtime.sendMessage({
      type: MSG_GUARD_OPEN,
      teaser: teaser.text,
      title: snapshot.title,
      ...(target ? { target } : {}),
      screen: screenHint(),
    } satisfies GuardOpenRequest);
    response = isGuardOpenResponse(raw) ? raw : null;
  } catch {
    // 刚重载扩展时 background 还没起来：这一次不弹，等下次离开
    noteGuard(instance, 'send-failed');
    return { ok: false, reason: 'send-failed' };
  }

  // busy（已经有一扇开着）不算弹过，否则限流额度会被空窗吃掉
  if (response?.ok !== true) {
    const busy = response?.reason === 'busy';
    noteGuard(instance, busy ? 'busy' : 'create-failed');
    return { ok: false, reason: busy ? 'busy' : 'send-failed' };
  }
  const now = Date.now();
  instance.guardOpen = true;
  instance.guardOpenAt = now;
  // 面板「试一下」只是演示：不能吃掉单篇 2 次额度，也不能把读者拖进 90s 冷却
  if (options.countQuota !== false) {
    instance.guardShown += 1;
    instance.guardLastAt = now;
  }
  noteGuard(instance, 'shown');
  return { ok: true };
}

/**
 * 调试面板每 250ms 轮询一次，面板一开页面立刻失焦。用「最近 700ms 有没有收到面板轮询」
 * 判断这次失焦是不是自家面板造成的——比一段固定的静默期准确，不会误伤「关掉面板马上去别的页」。
 */
const PANEL_PING_WINDOW_MS = 700;
/** 小窗最长存活 20s（自动收起），留一倍余量；超过就认定回执丢了，别再卡住判定 */
const GUARD_OPEN_TTL_MS = 40_000;

/**
 * 这一次能不能弹。返回 null 表示可以；否则返回跳过原因（同时记进 guardReason）。
 * 自动路径与链接拦截共用，保证两边口径一致——否则「点链接没反应」会查不清是哪条规则拦的。
 */
function guardBlockReason(instance: PageInstance): string | null {
  if (!leaveGuardEnabled) return 'off';
  if (instance.guardOpen) {
    // 小窗 20s 自动收起；超过 40s 还记着「开着」，说明它是被 X 关的、回执没送到，自愈
    if (Date.now() - instance.guardOpenAt < GUARD_OPEN_TTL_MS) return 'busy';
    instance.guardOpen = false;
  }
  // 引子正在说（或正在生成）就先让人走：两条挽留不能挤在同一秒
  if (instance.generating || instance.lastHook || instance.machine.state === 'hook') return 'hook';

  const snapshot = instance.reader?.getSnapshot();
  if (!snapshot?.eligible) return 'no-reader';

  const decision = decideGuard({
    now: Date.now(),
    progress: snapshot.progress,
    state: { shown: instance.guardShown, gaveUp: instance.guardGaveUp, lastShownAt: instance.guardLastAt },
  });
  if (!decision.show) return decision.reason;

  // 挑不出能当引子的原话就别弹：小窗上空着一句原文，不如不打扰
  const paragraphs = instance.reader?.getParagraphs?.() ?? [];
  if (!pickTeaser(paragraphs, snapshot.progress)) return 'no-teaser';
  return null;
}

/** 自动路径（切窗口 / 切标签页）：先过判定，再开窗。跳过都静默，但会留原因 */
async function maybeShowGuard(instance: PageInstance): Promise<void> {
  const blocked = guardBlockReason(instance);
  if (blocked) {
    noteGuard(instance, blocked);
    return;
  }
  await openGuard(instance);
}

/** 调试面板的「试一下」：绕过单篇限流与开关，其余规则不变（演示与人工验收用） */
async function forceGuard(instance: PageInstance | null): Promise<DebugGuardResponse> {
  if (!instance) return { ok: false, reason: 'no-reader' };
  const attempt = await openGuard(instance, undefined, { countQuota: false });
  return attempt.ok ? { ok: true } : { ok: false, reason: attempt.reason };
}

/**
 * 同步判定：这次链接点击要不要按住。
 * 必须同步——捕获阶段不 preventDefault，页面就已经跳走了，异步读完设置再拦是来不及的。
 */
function shouldHoldFor(instance: PageInstance): boolean {
  const blocked = guardBlockReason(instance);
  if (blocked) {
    noteGuard(instance, blocked);
    return false;
  }
  return true;
}

/** 放行：小窗没能开出来时，把读者原本要去的那一页补上，别让人白点一下 */
function releaseTarget(target: LeaveTarget): void {
  if (target.newTab) {
    const opened = window.open(target.url, '_blank', 'noopener');
    if (opened) return;
  }
  window.location.assign(target.url);
}

/**
 * 按住了链接 → 弹窗问。
 * 已经有一扇窗开着（busy）时不放行：读者正在被问，这时候悄悄跳走等于绕过了守护。
 */
async function holdAndAsk(instance: PageInstance, target: LeaveTarget): Promise<void> {
  const attempt = await openGuard(instance, target);
  if (attempt.ok || attempt.reason === 'busy') return;
  releaseTarget(target);
}

/** 同一部位连续蹭不加戏：动作之间有间隔，否则鼠标划过去像卡碟 */
const HOVER_COOLDOWN_MS = 3200;
/** 拖动时元素在动，命中矩形最多 400ms 刷一次，不做每帧布局读取 */
const RECT_REFRESH_MS = 400;

/**
 * 播一次碰撞动作。动作是「表演层」，不写 machine：六态仍只由阅读行为驱动（R03）。
 * 同一时刻只保留一个动作，后来的覆盖前一个，避免 GIF 与 keyframes 打架。
 */
function playPetAction(instance: PageInstance, action: PetAction): void {
  const pet = instance.pet;
  if (!pet) return;
  const spec = ACTIONS[action];
  if (instance.actionTimer) window.clearTimeout(instance.actionTimer);
  pet.playAction(action);
  if (instance.bubble && spec.line) {
    instance.bubble.show(spec.line, action === 'tickle' ? 'warm' : 'neutral');
  }
  instance.actionTimer = window.setTimeout(() => {
    instance.actionTimer = 0;
    pet.playAction(null);
  }, spec.durationMs);
}

/** 鼠标碰到桌宠：按落点分四区给四种反应（R04：只听桌宠自身区域的事件） */
function attachHitReactions(instance: PageInstance): void {
  const pet = instance.pet;
  if (!pet) return;
  const { signal } = instance.controller;
  let rect = pet.element.getBoundingClientRect();
  let rectAt = Date.now();
  let lastZone: PetZone | null = null;
  let lastActionAt = 0;

  const zoneAt = (event: PointerEvent): PetZone => {
    const now = Date.now();
    if (now - rectAt > RECT_REFRESH_MS) {
      rect = pet.element.getBoundingClientRect();
      rectAt = now;
    }
    return classifyZone(
      event.clientX - rect.left,
      event.clientY - rect.top,
      rect.width,
      rect.height,
    );
  };

  const react = (zone: PetZone): void => {
    const now = Date.now();
    // 调试点按 / 自动巡演期间让位，否则刚点出来的样子一秒就被鼠标改掉
    if (now < instance.debugHoldUntil) return;
    // 引子挂在气泡上，不打断（气泡里是等着读的文案）
    if (instance.lastHook || instance.machine.state === 'hook' || instance.machine.state === 'working') {
      return;
    }
    if (now - lastActionAt < HOVER_COOLDOWN_MS) return;
    lastActionAt = now;
    const action = ACTION_BY_ZONE[zone];
    // 动作期间冻结状态机：否则停滞计时正好到点，动作播一半就被切走
    instance.debugHoldUntil = now + ACTIONS[action].durationMs;
    playPetAction(instance, action);
  };

  pet.element.addEventListener(
    'pointerenter',
    (event) => {
      lastZone = zoneAt(event);
      react(lastZone);
    },
    { signal },
  );
  pet.element.addEventListener(
    'pointermove',
    (event) => {
      const zone = zoneAt(event);
      if (zone === lastZone) return;
      lastZone = zone;
      react(zone);
    },
    { passive: true, signal },
  );
  pet.element.addEventListener(
    'pointerleave',
    () => {
      lastZone = null;
    },
    { signal },
  );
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
  attachHitReactions(instance);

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
    actionTimer: 0,
    loopTimer: 0,
    loopIndex: 0,
    loopRunning: false,
    guardShown: 0,
    guardGaveUp: false,
    guardLastAt: 0,
    guardOpen: false,
    guardOpenAt: 0,
    lastPanelPingAt: 0,
    guardReason: 'idle',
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

  // 意图检测一创建就挂上：即使正文还在异步渲染（不合格），等 reader 转合格后 fireHook 自会返回
  attachIntent({
    win: window,
    doc: document,
    signal: controller.signal,
    onTrigger: () => {
      void fireHook(instance);
    },
  });

  // 点链接离开：捕获阶段按住跳转，人还留在文章页，确认后才放行（第二版需求）
  attachLeaveIntent({
    win: window,
    doc: document,
    signal: controller.signal,
    shouldHold: () => shouldHoldFor(instance),
    onHold: (target) => {
      void holdAndAsk(instance, target);
    },
  });

  // 离开守护：点别的窗口（blur）或切标签页（hidden）后 0.9s 判定一次。
  // 合格性、限流与开关都在 maybeShowGuard 里判，这里只负责「人是不是真的走了」
  attachLeaveWatch({
    win: window,
    doc: document,
    signal: controller.signal,
    // 面板刚还在轮询 → 这次失焦是它自己造成的，不进判定
    shouldArm: () => Date.now() - instance.lastPanelPingAt >= PANEL_PING_WINDOW_MS,
    onLeave: () => {
      void maybeShowGuard(instance);
    },
    onReturn: () => {
      instance.guardOpen = false;
    },
  });

  current = instance;
}

function unmount(): void {
  const instance = current;
  if (!instance) return;
  current = null;
  if (instance.tickTimer) window.clearInterval(instance.tickTimer);
  stopDebugLoop(instance);
  if (instance.hookTimer) window.clearTimeout(instance.hookTimer);
  if (instance.hookShowTimer) window.clearTimeout(instance.hookShowTimer);
  if (instance.actionTimer) window.clearTimeout(instance.actionTimer);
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
  const action = current.pet?.currentAction() ?? undefined;
  const hook = current.lastHook ?? undefined;
  return {
    ok: true,
    snapshot,
    loop: current.loopRunning,
    guard: { shown: current.guardShown, gaveUp: current.guardGaveUp, reason: current.guardReason },
    ...(pet ? { pet } : {}),
    ...(action ? { action } : {}),
    ...(hook ? { hook } : {}),
  };
}

/** 六态点按（2-1）：直接落到目标态并冻结 tick 一段时间，人工逐个看 GIF 与气泡 */
function forceState(state: PetState, holdMs = 15000): DebugStateResponse {
  const instance = current;
  if (!instance?.pet) return { ok: false, reason: 'no-pet' };
  const now = Date.now();
  instance.machine = { state, since: now };
  instance.debugHoldUntil = now + holdMs;
  if (instance.actionTimer) {
    window.clearTimeout(instance.actionTimer);
    instance.actionTimer = 0;
  }
  renderPet(instance);
  return { ok: true, pet: state };
}

/**
 * 动作点按：只播表演层，不动 machine。
 * 静默期取动作时长与面板给的 holdMs 的较大值，否则 tick 会在动作播到一半时把 GIF 收回去。
 */
function forceAction(action: PetAction, holdMs = 0): DebugStateResponse {
  const instance = current;
  if (!instance?.pet) return { ok: false, reason: 'no-pet' };
  const duration = ACTIONS[action].durationMs;
  instance.debugHoldUntil = Date.now() + Math.max(duration, holdMs);
  playPetAction(instance, action);
  return { ok: true, pet: instance.machine.state, action };
}

/** 巡演节拍：动作时长 2.0–2.6s，节拍取 2.6s，正好播完就换下一个 */
const DEBUG_LOOP_MS = 2600;

function stopDebugLoop(instance: PageInstance): void {
  if (instance.loopTimer) {
    // 巡演是串行 setTimeout，不是 setInterval
    window.clearTimeout(instance.loopTimer);
    instance.loopTimer = 0;
  }
  instance.loopRunning = false;
}

/**
 * 自动巡演：六态 → 四个碰撞动作，循环往复。
 * 跑在 content 里而不是 popup 里：popup 一失焦就销毁，巡演会断（2-6 要连着看十个）。
 * 只切展示层，不写 storage，也不伪造阅读行为（R03）。
 */
function startDebugLoop(instance: PageInstance): void {
  stopDebugLoop(instance);
  instance.loopRunning = true;
  instance.loopIndex = 0;
  const total = PET_STATES.length + PET_ACTIONS.length;

  const step = (): void => {
    if (!instance.pet) {
      stopDebugLoop(instance);
      return;
    }
    const i = instance.loopIndex % total;
    instance.loopIndex += 1;
    // 六态走 2.6s 节拍；动作按各自 GIF 时长走，否则 4.5s 的新素材会被切掉一半
    let dwell = DEBUG_LOOP_MS;
    if (i < PET_STATES.length) {
      const state = PET_STATES[i];
      if (state) forceState(state, dwell + 200);
    } else {
      const action = PET_ACTIONS[i - PET_STATES.length];
      if (action) {
        dwell = Math.max(dwell, ACTIONS[action].durationMs);
        // 静默期比驻留多 200ms：否则 tick 会在换项的空档把状态抢回去
        forceAction(action, dwell + 200);
      }
    }
    instance.loopTimer = window.setTimeout(step, dwell);
  };
  step();
}

function setDebugLoop(running: boolean): DebugLoopResponse {
  const instance = current;
  if (!instance?.pet) return { ok: false, reason: 'no-pet' };
  if (running) startDebugLoop(instance);
  else stopDebugLoop(instance);
  return { ok: true, running: instance.loopRunning };
}

// 整页只注册一个消息监听：实例随 SPA 切换重建，监听器不随实例累积。
function onMessage(
  message: unknown,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (response?: GetStateResponse | DebugStateResponse | DebugLoopResponse | DebugGuardResponse) => void,
): boolean | void {
  const payload = message as
    | {
        type?: unknown;
        state?: unknown;
        action?: unknown;
        holdMs?: unknown;
        running?: unknown;
      }
    | null;
  if (payload?.type === MSG_NAVIGATION) {
    reconcile();
    return;
  }
  if (payload?.type === MSG_GET_STATE) {
    if (current) current.lastPanelPingAt = Date.now();
    sendResponse(getState());
    return;
  }
  // 小窗关掉后的两条回执：返回文章给个正反馈，忍痛离开则本篇不再拦（R02 的分寸）
  if (payload?.type === MSG_GUARD_RETURNED) {
    const instance = current;
    if (instance) {
      instance.guardOpen = false;
      playPetAction(instance, 'wave');
      instance.bubble?.show('这就对了，接着看', 'warm');
    }
    return;
  }
  if (payload?.type === MSG_GUARD_LEFT) {
    if (current) {
      current.guardOpen = false;
      current.guardGaveUp = true;
    }
    return;
  }
  if (payload?.type === MSG_DEBUG_GUARD) {
    // 异步响应：调试面板要拿到「没弹出来的原因」
    void forceGuard(current).then(sendResponse);
    return true;
  }
  if (payload?.type === MSG_DEBUG_LOOP) {
    sendResponse(setDebugLoop(payload.running === true));
    return;
  }
  if (payload?.type === MSG_DEBUG_STATE) {
    // 人工点按意味着「我就要看这一个」，先把巡演停掉，免得两秒后又被换走
    if (current) stopDebugLoop(current);
    const holdMs = typeof payload.holdMs === 'number' && payload.holdMs > 0 ? payload.holdMs : undefined;
    // action 优先：自动巡演里动作与六态共用同一条通道，省得再开一种消息类型
    if (payload.action !== undefined) {
      sendResponse(
        isPetAction(payload.action)
          ? forceAction(payload.action, holdMs)
          : { ok: false, reason: 'no-pet' },
      );
      return;
    }
    const state = payload.state as PetState;
    sendResponse(PET_STATES.includes(state) ? forceState(state, holdMs) : { ok: false, reason: 'no-pet' });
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
  leaveGuardEnabled = settings.leaveGuard !== false;

  // 面板一改开关就生效，不需要刷新页面；同时把 storage 变更的窄口留在这里
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const next = (changes.settings?.newValue as { leaveGuard?: unknown } | undefined)?.leaveGuard;
    if (typeof next === 'boolean') leaveGuardEnabled = next;
  });

  // 未配置代理（或演示模式）走本地 mock：不联网、不花额度，产物标记为 template（R06）
  let provider: HookProvider;
  if (settings.demoMode || !settings.proxyEndpoint) {
    provider = createMockProvider();
    console.info('[zhpet] 未配置代理或处于演示模式，引子由本地模板产出（source=template）');
  } else {
    provider = createProxyProvider({ endpoint: settings.proxyEndpoint, sessionId: await readSessionId() });
  }
  pipeline = createHookPipeline({
    provider,
    cache: hookCache,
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
