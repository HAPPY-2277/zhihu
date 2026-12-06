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
import { createFailureLayer, type FailureKind } from './anomaly';
import { patchSettings, readSessionId, readSettings } from './settings';
import { attachIntent } from './intent-dom';
import { buildTemplateHooks, bucketOf, createHookPipeline, sliceWindow, type HookPipeline, type HookRunResult } from './hook';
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
import { dlog } from '../shared/log';
import { createFootprintStore, type FootprintStore } from '../shared/footprint-store';
import { createSessionTracker, type SessionTrackerHandle } from './session-tracker';
import { createMockProvider, createProxyProvider, type HookProvider } from './hook-provider';
import { decideGuard, isGuardOpenResponse } from './leave-guard';
import { attachLeaveIntent } from './leave-intent';
import { attachLeaveWatch } from './leave-watch';
import { HOOK_MAX_CHARS } from '../shared/deterministic';
import { pickTeaser } from '../shared/teaser';
import {
  createGuardSummaryCache,
  labelGuardSummary,
  type GuardSummaryCache,
} from './guard-summary';
import { contentIdFromUrl } from '../shared/content-id';
import {
  MSG_DEBUG_GUARD,
  MSG_DEBUG_LOOP,
  MSG_DEBUG_STATE,
  MSG_DEMO_DEGRADE,
  MSG_DEMO_REPLAY,
  MSG_DEMO_RESET,
  MSG_DEMO_TRIGGER,
  MSG_GET_STATE,
  MSG_GUARD_LEFT,
  MSG_GUARD_OPEN,
  MSG_GUARD_RETURNED,
  MSG_NAVIGATION,
  type DebugGuardResponse,
  type DebugLoopResponse,
  type DebugStateResponse,
  type DemoCommandResponse,
  type GetStateResponse,
  type GuardOpenRequest,
  type GuardOpenResponse,
  type ScreenHint,
} from '../shared/messages';
import type { LeaveTarget } from '../shared/leave-target';
import type { AnomalyKind, HookSource, PetPosition, ReaderHandle, Settings } from '../shared/types';

declare global {
  interface Window {
    __zhpetPageLoaded?: boolean;
  }
}

const POLL_INTERVAL_MS = 200;
/** 解析失败提示的等待窗口：reader 自己有 3s 重试窗口，别在它还在试的时候就报错 */
const PARSE_FAILURE_DELAY_MS = 3_800;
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
  /** 演示模式「强制降级」：下一次生成跳过模型，直接走模板（T5-4） */
  forceDegrade: boolean;
  /** 解析失败提示的延时器（3.8s），unmount 时清掉 */
  parseTimer: number;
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
  /** 守护小窗的后文总结：按进度桶预生成，离开时直接取（2026-12-07 增量） */
  summaryCache: GuardSummaryCache;
  /** 预生成在跑：同页同时只跑一条，避免与第一层引子抢额度 */
  prewarming: boolean;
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
/** T3-6：缓存落盘后跨页复用；bootstrap 时水合，未水合前不触发引子 */
let hookCache: ReturnType<typeof createPersistentHookCache> | null = null;
/** T3-9：限流状态在内存里同步判定，展示后异步落盘（R02） */
let hookLimitStore: HookLimitStore | null = null;
let limitState: HookLimitState = EMPTY_LIMIT_STATE;
/** T4-2：足迹攒批写盘；启动时清 14 天前的 key */
let footprintStore: FootprintStore | null = null;
/** T5-1：异常态提示卡（独立宿主，桌宠没挂上也要能提示） */
const failureLayer = createFailureLayer(document);
/** T5-4：演示模式是否开启；由 settings 与 storage.onChanged 双向维护 */
let demoModeOn = false;
/** 当前生效的引子提供方，演示模式切换时重建 */
let activeProvider: HookProvider | null = null;
/** provider 的关键配置指纹：代理地址或演示开关变了才重建，避免无关设置也重开流水线 */
let providerKey = '';
/** sessionId 异步读出后填这里；provider 构造是同步的，所以先给占位再由 bootstrap 覆盖 */
let sessionIdForProvider = '';

/**
 * 选引子提供方：只按「有没有配置代理」决定，不看演示模式。
 * 演示模式的职责是给演示者手动控制权（强制触发 / 回放 / 强制降级），
 * 而不是偷偷把模型换掉——换了却不标注，比不换更糟（R06）。
 * 没有代理时用本地模板，气泡与详情会带［演示］标记。
 */
function pickProvider(settings: Settings): HookProvider {
  if (!settings.proxyEndpoint) return createMockProvider();
  return createProxyProvider({ endpoint: settings.proxyEndpoint, sessionId: sessionIdForProvider });
}

/** 用新的设置重建 provider 与流水线：演示模式或代理地址变化后 MUST 立刻生效（T5-4 完成信号） */
function rebuildProvider(settings: Settings): void {
  demoModeOn = settings.demoMode;
  providerKey = `${settings.demoMode ? 1 : 0}|${settings.proxyEndpoint ?? ''}`;
  activeProvider = pickProvider(settings);
  if (!hookCache) return;
  pipeline = createHookPipeline({
    provider: activeProvider,
    cache: hookCache,
    log: (entry) => {
      if (!entry.ok || entry.step === 'cache') dlog('[zhpet-hook]', entry.step, `${entry.ms}ms`, entry.note ?? '');
    },
  });
}

/** 把降级理由映射成提示卡类型；返回 null 表示这次不算需要打扰用户的异常 */
function failureOfDegrade(degrade: string | null | undefined): FailureKind | null {
  if (degrade === 'timeout') return 'timeout';
  if (degrade === 'quota') return 'quota';
  if (degrade === 'gate' || degrade === 'schema' || degrade === 'no-window') return 'empty';
  return null;
}

function renderPet(instance: PageInstance): void {
  const { pet, bubble, machine } = instance;
  if (!pet || !bubble) return;
  pet.setState(machine.state);
  // 有引子就优先上屏（≤42 字）：只要 lastHook 在，文案就必须可见。
  // 不按状态门控的原因：状态机有 1.5s 最短驻留（E06），刚重置或刚换页时 hook-start 会被挡回，
  // 此时若还等状态切到 hook/working，气泡就会显示成「我在这儿」这种占位文本（实测踩到过）。
  if (instance.lastHook) {
    // R06：模板/保底产出必须能被一眼认出来，不能让人误以为是模型写的（P3 §6.4 遗留）
    const label = instance.lastHook.source === 'llm' ? '' : '［演示］';
    bubble.show(`${label}${instance.lastHook.text}`, 'warm', HOOK_MAX_CHARS);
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

/** 演示模式的「强制降级」：绕开 provider，直接用门禁前的模板出三条（结果仍要过门禁） */
function degradeLocally(contentId: string, progress: number, paragraphs: Parameters<typeof sliceWindow>[0]): HookRunResult {
  const { from, to } = sliceWindow(paragraphs, progress);
  const window = paragraphs.slice(from, to);
  const hooks = buildTemplateHooks({
    contentId,
    bucket: bucketOf(progress),
    progress,
    window,
    tension: null,
    now: Date.now(),
  });
  return { hooks, source: 'template', cached: false, degrade: 'quota', window: { from, to }, steps: [] };
}

/**
 * 一次引子生成（T3-3）。由离开意图触发，跑七步流水线，把结果挂到气泡上。
 * 失败与降级都不在这里判：流水线保证「要么有文案，要么明确没有」，这里只负责展示。
 */
async function fireHook(instance: PageInstance, options: { ignoreLimit?: boolean } = {}): Promise<void> {
  const skip = (why: string): void => {
    if (instance.host) instance.host.element.dataset.hookSkip = why;
  };
  if (!hookCache) return skip('no-cache');
  if (instance.generating) return skip('generating');
  const snapshot = instance.reader?.getSnapshot();
  if (!snapshot?.eligible) return skip('ineligible');

  const paragraphs = instance.reader?.getParagraphs?.() ?? [];
  if (paragraphs.length === 0) return skip('no-paragraphs');
  if (instance.host) instance.host.element.dataset.hookSkip = '';

  instance.generating = true;
  const hookStartedAt = Date.now();
  try {
    const contentId = await instance.contentId;
    // R02：单篇第 3 次与全局 30 分钟冷却 MUST 拦在生成前，省额度也不打扰。
    // 演示模式下的「强制触发」是唯一例外，且只在 demoMode 打开时可达（T5-4）。
    const decision = evaluateHookLimit(limitState, contentId, hookStartedAt);
    if (!decision.allowed && !options.ignoreLimit) {
      if (instance.host) {
        instance.host.element.dataset.hookBlocked = decision.reason;
        instance.host.element.dataset.hookCount = String(decision.count);
      }
      dlog('[zhpet-hook] blocked', decision.reason, `count=${decision.count}`);
      return;
    }
    if (instance.host) instance.host.element.dataset.hookBlocked = '';

    applyEvent(instance, { type: 'hook-start', now: hookStartedAt });
    let result: HookRunResult;
    if (instance.forceDegrade) {
      // 演示模式的「强制降级」：不调模型，直接用模板（T5-4）；只降一次，避免开关忘了关
      instance.forceDegrade = false;
      result = degradeLocally(contentId, snapshot.progress, paragraphs);
    } else if (pipeline) {
      result = await pipeline.run({
        contentId,
        title: snapshot.title,
        progress: snapshot.progress,
        paragraphs,
      });
    } else {
      return skip('no-pipeline');
    }

    // T5-1：超时 / 额度 / 空结果都要有一条明确提示 + 重试入口，不能安静地坏掉
    const failKind = failureOfDegrade(result.degrade);
    if (failKind) {
      failureLayer.show(failKind, {
        detail: failKind === 'empty' && result.hooks.length === 0 ? '没有产出可用文案' : undefined,
        onRetry: () => void fireHook(instance),
      });
    } else {
      failureLayer.hide();
    }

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
  } catch (error) {
    // 未预料的异常不能让气泡与状态机一起卡住：留一条痕，机器取数能看到
    if (instance.host) instance.host.element.dataset.hookError = String(error);
    console.warn('[zhpet-hook] 生成失败', error);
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

/**
 * 预生成守护小窗的后文总结（2026-12-07 增量）。
 *
 * 触发点是阅读进度变化，不额外开定时器：读者没动就不烧额度。
 * 与第一层引子共用同一条流水线与同一份缓存——同一个 contentId:bucket 只会真调一次模型。
 * 任何失败都写回 null：小窗那时退回只显示原句，绝不临场编。
 */
async function prewarmGuardSummary(instance: PageInstance): Promise<void> {
  const snapshot = instance.reader?.getSnapshot();
  if (!snapshot?.eligible) return;
  if (!pipeline || !hookCache) return;
  // 引子正在生成 / 上一轮预热没结束：这一轮让开，等下一次进度变化再来
  if (instance.generating || instance.prewarming) return;
  if (!instance.summaryCache.needs(snapshot.progress)) return;

  const paragraphs = instance.reader?.getParagraphs?.() ?? [];
  if (paragraphs.length === 0) return;

  instance.prewarming = true;
  const bucket = instance.summaryCache.begin(snapshot.progress);
  try {
    const contentId = await instance.contentId;
    const result = await pipeline.run({
      contentId,
      title: snapshot.title,
      progress: snapshot.progress,
      paragraphs,
    });
    const hook = result.hooks[0];
    instance.summaryCache.settle(bucket, hook ? { text: hook.text, source: result.source, bucket } : null);
    // 额度打穿就停：继续预热只会把 429 连成一片，正式演示时反而一条可用的都没有
    if (result.degrade === 'quota') instance.summaryCache.stop();
  } catch {
    instance.summaryCache.settle(bucket, null);
  } finally {
    instance.prewarming = false;
  }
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

  // 预生成的总结：读到这里时这一个桶已经算好就直接用；没赶上就不传，小窗只显示原句
  const summary = instance.summaryCache.get(snapshot.progress);

  let response: GuardOpenResponse | null = null;
  try {
    const raw: unknown = await chrome.runtime.sendMessage({
      type: MSG_GUARD_OPEN,
      teaser: teaser.text,
      ...(summary ? { summary: labelGuardSummary(summary) } : {}),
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
    tracker: null,
    checkpointTimer: 0,
    forceDegrade: false,
    parseTimer: 0,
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
    summaryCache: createGuardSummaryCache(),
    prewarming: false,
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
      // 进度一变就试着预热守护总结：去重、区间与额度上限都在 needs() 里判，这里不重复判
      if (snapshot.eligible) void prewarmGuardSummary(instance);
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

  // T5-1：解析失败要说话。等 reader 自己的 3s 重试窗口过完再判断，
  // 否则正文还在异步渲染时会误报；只有「确实一段都没拿到」才算失败，短正文是既定策略不算。
  instance.parseTimer = window.setTimeout(() => {
    if (current !== instance) return;
    const latest = instance.reader?.getSnapshot();
    if (!latest || latest.eligible || latest.reason !== 'no-content') return;

    const retryParse = (): void => {
      const next = instance.reader?.reparse?.();
      if (next?.eligible) {
        // 重新解析成功后补挂桌宠：正常路径里这段由 reader 的 onUpdate 完成
        if (!instance.host) instance.host = mountHost();
        if (instance.host && !instance.pet) attachPet(instance, instance.host);
        return;
      }
      failureLayer.show('parse', {
        detail: `仍然只有 ${next?.paragraphCount ?? 0} 段，刷新页面试试`,
        onRetry: retryParse,
      });
    };

    failureLayer.show('parse', {
      detail: `有效段落 ${latest.paragraphCount}`,
      onRetry: retryParse,
    });
  }, PARSE_FAILURE_DELAY_MS);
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
  // 先收会话再拆实例：end 里要读 reader 已算好的进度，顺序反了会丢最后一段停留
  instance.tracker?.end();
  instance.tracker = null;
  if (instance.tickTimer) window.clearInterval(instance.tickTimer);
  if (instance.checkpointTimer) window.clearInterval(instance.checkpointTimer);
  if (instance.parseTimer) window.clearTimeout(instance.parseTimer);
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

/** 演示模式四开关（T5-4）。未开演示模式一律拒绝，演示能力不许漏进日常路径 */
function demoCommand(type: string): DemoCommandResponse {
  if (!demoModeOn) return { ok: false, reason: 'demo-off' };
  const instance = current;
  if (!instance?.reader) return { ok: false, reason: 'not-ready' };
  if (!instance.reader.getSnapshot().eligible) return { ok: false, reason: 'not-ready' };

  if (type === MSG_DEMO_TRIGGER) {
    if (!instance.pet) return { ok: false, reason: 'no-pet' };
    void fireHook(instance, { ignoreLimit: true });
    return { ok: true, detail: '已强制触发一次引子' };
  }

  if (type === MSG_DEMO_REPLAY) {
    if (!instance.lastHook) {
      void fireHook(instance, { ignoreLimit: true });
      return { ok: true, detail: '还没有上一条，先生成一条' };
    }
    // 回放只重放上屏动作：不重新算限流、不消耗额度，机器取数仍读同一份 dataset
    const hook = instance.lastHook;
    instance.machine = { state: 'hook', since: Date.now() };
    instance.lastHook = hook;
    renderPet(instance);
    if (instance.hookTimer) window.clearTimeout(instance.hookTimer);
    instance.hookTimer = window.setTimeout(() => {
      instance.hookTimer = 0;
      instance.lastHook = null;
      applyEvent(instance, { type: 'hook-close', now: Date.now() });
    }, 6000);
    return { ok: true, detail: '回放上一条引子' };
  }

  if (type === MSG_DEMO_DEGRADE) {
    instance.forceDegrade = true;
    void fireHook(instance, { ignoreLimit: true });
    return { ok: true, detail: '本次生成走模板降级' };
  }

  // MSG_DEMO_RESET：把本页的内存态清回初始，盘上的真实足迹一个字节都不动
  limitState = EMPTY_LIMIT_STATE;
  void hookLimitStore?.save(limitState);
  // 重置也要清引子缓存：不清的话「强制触发」会命中原先的模板结果，根本走不到模型
  void hookCache?.clear();
  failureLayer.hide();
  instance.forceDegrade = false;
  instance.lastHook = null;
  if (instance.host) {
    instance.host.element.dataset.hookDegrade = '';
    instance.host.element.dataset.hookSource = '';
    instance.host.element.dataset.hookBlocked = '';
  }
  if (instance.hookTimer) window.clearTimeout(instance.hookTimer);
  instance.hookTimer = 0;
  instance.machine = { state: 'greet', since: Date.now() };
  renderPet(instance);
  return { ok: true, detail: '限流计数与演示状态已重置' };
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
  sendResponse: (
    response?: GetStateResponse | DebugStateResponse | DebugLoopResponse | DebugGuardResponse | DemoCommandResponse,
  ) => void,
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
    return;
  }
  if (
    payload?.type === MSG_DEMO_TRIGGER ||
    payload?.type === MSG_DEMO_REPLAY ||
    payload?.type === MSG_DEMO_DEGRADE ||
    payload?.type === MSG_DEMO_RESET
  ) {
    sendResponse(demoCommand(payload.type));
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

  // T3-6：先把盘上缓存水合进内存，运行时命中走同步路径、不碰异步存储（≤200ms）
  const cache = createPersistentHookCache({ area: chromeLocalArea() });
  const hydration = await cache.hydrate();
  hookCache = cache;
  // T3-9：限流状态从盘上恢复；读失败按空状态处理，宁可少出一条也不越红线
  hookLimitStore = createHookLimitStore(chromeLocalArea());
  limitState = await hookLimitStore.load();
  dlog('[zhpet] hook cache', `loaded=${hydration.loaded}`, `pruned=${hydration.pruned}`);

  // 未配置代理时走本地 mock：不联网、不花额度，产物标记为 template（R06）
  sessionIdForProvider = await readSessionId();
  rebuildProvider(settings);
  dlog('[zhpet] provider', activeProvider?.source ?? 'none', `demo=${settings.demoMode}`);

  // 演示模式开关必须「切换即生效」：storage 一变就重建 provider，不用刷新页面（T5-4）
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.settings) return;
    void readSettings().then((next) => {
      const nextKey = `${next.demoMode ? 1 : 0}|${next.proxyEndpoint ?? ''}`;
      if (nextKey === providerKey) return;
      rebuildProvider(next);
      if (!next.demoMode) {
        // 关掉演示模式不能留残留：降级开关、提示卡与 dataset 标记一并收回（5-2 的判定口）
        failureLayer.hide();
        const instance = current;
        if (instance) {
          instance.forceDegrade = false;
          instance.lastHook = null;
          if (instance.host) {
            instance.host.element.dataset.hookDegrade = '';
            instance.host.element.dataset.hookSource = '';
            instance.host.element.dataset.hookBlocked = '';
          }
          if (instance.pet) {
            instance.machine = { state: 'idle', since: Date.now() };
            renderPet(instance);
          }
        }
      }
    });
  });
  // T4-2：足迹写盘层与 14 天清理；pagehide 强制 flush，避免关页丢最后一批
  const area = chromeLocalArea();
  if (area) {
    footprintStore = createFootprintStore({ area });
    void footprintStore.prune().then((pruned) => {
      if (pruned.length > 0) dlog('[zhpet] 清理过期足迹', pruned.length, '个 key');
    });
    window.addEventListener(
      'pagehide',
      () => {
        void footprintStore?.flush();
      },
      { once: true },
    );
  }

  chrome.runtime.onMessage.addListener(onMessage);
  // E04：webNavigation 为主信号（background 转发），200ms 轮询兜底；不覆写 history.pushState。
  window.setInterval(reconcile, POLL_INTERVAL_MS);
  reconcile();
}

void bootstrap();
