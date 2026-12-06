// content ↔ popup / background 的消息协议（docs/p1-division.md §3.2）。
// 只传可序列化快照，不共享可变状态。

import type { LeaveTarget } from './leave-target';
import type {
  HookSource,
  IneligibleReason,
  OutboundPayload,
  PetAction,
  PetState,
  ReaderSnapshot,
} from './types';

export const MSG_GET_STATE = 'zhpet:get-state';
export const MSG_NAVIGATION = 'zhpet:navigation';
/** 调试面板逐个点按六态（验收 2-1）；只切换展示态，不伪造阅读行为参与评分 */
export const MSG_DEBUG_STATE = 'zhpet:debug-state';
/** 自动巡演开关（验收 2-6）。跑在 content 里，popup 关掉也能继续演 */
export const MSG_DEBUG_LOOP = 'zhpet:debug-loop';
/** content → background：请求代理转发一次引子生成（T3-3）。background 无状态，不缓存 */
export const MSG_HOOK_REQUEST = 'zhpet:hook-request';
/** dashboard → background：查询「知识图谱邻居」（T4-6）。background 只转发，不缓存 */
export const MSG_NEIGHBOR_REQUEST = 'zhpet:neighbor-request';

/**
 * 演示模式四开关（T5-4）。只在 `settings.demoMode === true` 时被 content 接受，
 * 正常模式下这四个消息一律拒绝——演示能力不许漏进日常路径。
 */
export const MSG_DEMO_TRIGGER = 'zhpet:demo-trigger';
export const MSG_DEMO_REPLAY = 'zhpet:demo-replay';
export const MSG_DEMO_DEGRADE = 'zhpet:demo-degrade';
export const MSG_DEMO_RESET = 'zhpet:demo-reset';

export interface DemoCommandRequest {
  type: typeof MSG_DEMO_TRIGGER | typeof MSG_DEMO_REPLAY | typeof MSG_DEMO_DEGRADE | typeof MSG_DEMO_RESET;
}

/**
 * popup → background → content 的演示命令中转。
 * 为什么要中转：popup 以独立标签页打开时（取证、录屏常见）「当前活动标签」就是它自己，
 * 直接按 active tab 发消息会打空。background 按 URL 找最近一个知乎长文页，行为可预期。
 */
export const MSG_DEMO_RELAY = 'zhpet:demo-relay';

export interface DemoRelayRequest {
  type: typeof MSG_DEMO_RELAY;
  command: DemoCommandRequest['type'];
  /** 已知目标标签页时直接指定；缺省由 background 找最近的知乎长文页 */
  tabId?: number;
}

export type DemoCommandResponse =
  | { ok: true; detail: string }
  | { ok: false; reason: 'demo-off' | 'no-pet' | 'not-ready' | 'blocked' | 'no-hook' };

/** content → background：读者离开，请求开一个离开守护小窗（2026-12-03 增量） */
export const MSG_GUARD_OPEN = 'zhpet:guard-open';
/** 守护小窗 → content：读者点了「返回文章」 */
export const MSG_GUARD_RETURNED = 'zhpet:guard-returned';
/** 守护小窗 → content：读者点了「忍痛离开」，本篇不再打扰 */
export const MSG_GUARD_LEFT = 'zhpet:guard-left';
/** popup → content：演示用，绕过单篇限流强制弹一次守护小窗 */
export const MSG_DEBUG_GUARD = 'zhpet:debug-guard';

export interface GetStateRequest {
  type: typeof MSG_GET_STATE;
}

export interface NavigationNotice {
  type: typeof MSG_NAVIGATION;
  url: string;
}

export interface DebugStateRequest {
  type: typeof MSG_DEBUG_STATE;
  /** 六态之一；与 action 二选一，同时给出时 action 优先 */
  state?: PetState;
  /** 碰撞动作（与六态并列的表演层）；调试面板「自动巡演」也会用这条通道 */
  action?: PetAction;
  /** 人工静默期，缺省 15s；自动巡演用较短的 2.6s 免得状态被冻住 */
  holdMs?: number;
}

export interface DebugLoopRequest {
  type: typeof MSG_DEBUG_LOOP;
  running: boolean;
}

export type DebugLoopResponse = { ok: true; running: boolean } | { ok: false; reason: 'no-pet' };

export type GetStateResponse =
  | {
      ok: true;
      snapshot: ReaderSnapshot;
      /** 当前桌宠状态；未挂桌宠时缺省（2-1 判定用） */
      pet?: PetState;
      /** 正在播的碰撞动作；动作态与六态并列，靠这个字段区分（2-6 判定用） */
      action?: PetAction;
      /** 自动巡演是否在跑 */
      loop?: boolean;
      /** 最近一次引子的展示信息，不含正文（调试面板与机器取数用） */
      hook?: { text: string; source: HookSource; cached: boolean };
      /** 离开守护计数与最近一次判定原因（2026-12-03 增量） */
      guard?: { shown: number; gaveUp: boolean; reason?: string };
    }
  | { ok: false; reason: IneligibleReason | 'not-ready' };

export type DebugStateResponse =
  | { ok: true; pet: PetState; action?: PetAction }
  | { ok: false; reason: 'no-pet' };

/**
 * 代理侧的动作，各自独立超时（plan §2.3 第 2/3/5 步）。
 * `oneshot` 是单次生成：把张力点与三条草稿合并到一次模型调用，
 * 给「单次就要 2–3s」的知乎直答用（2026-12-02 接入，见 P3 留档修订）。
 */
export type HookRequestAction = 'tension' | 'generate' | 'rewrite' | 'oneshot';

export interface HookRequest {
  type: typeof MSG_HOOK_REQUEST;
  endpoint: string;
  action: HookRequestAction;
  payload: OutboundPayload;
}

export type HookRequestResponse =
  | { ok: true; data: unknown }
  /** quota：服务端额度耗尽（429/403），与普通 http 失败分开，UI 要提示「换条路」而不是「网络抖了」 */
  | { ok: false; reason: 'bad-endpoint' | 'timeout' | 'http' | 'network' | 'quota' };

/** 邻居卡片：只带公开展示字段，不落盘、不进日志 */
export interface NeighborItem {
  title: string;
  url: string;
  excerpt: string;
  votes: number;
  comments: number;
  author: string;
}

export interface NeighborRequest {
  type: typeof MSG_NEIGHBOR_REQUEST;
  endpoint: string;
  /** 用当前帖子标题作 Query（plan §2.4） */
  query: string;
  count?: number;
}

export type NeighborResponse =
  | { ok: true; items: NeighborItem[] }
  | { ok: false; reason: 'bad-endpoint' | 'timeout' | 'http' | 'network' | 'empty' | 'quota' };

/**
 * 离开守护开窗请求。只带「一句原文 + 标题」：正文段落不出站，
 * 小窗是扩展自己的页面，也不需要更多上下文（§0.7）。
 */
/** 读者当前屏幕的可用区域（工作区，不含任务栏）：小窗要落在屏幕正中 */
export interface ScreenHint {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface GuardOpenRequest {
  type: typeof MSG_GUARD_OPEN;
  /** 原文里逐字取的一句，MUST NOT 由模型改写（R01） */
  teaser: string;
  /**
   * 预生成的后文总结（2026-12-07 增量）：阅读过程中按进度桶提前生成并缓存，
   * 离开时直接取用，小窗不等模型。缺省表示这次预热没赶上，降级为只显示原句（不编）。
   */
  summary?: string;
  /** 文章标题，小窗里做上下文提示 */
  title: string;
  /**
   * 被按住的跳转目标（2026-12-03 第二版）：读者点了会离开本文的链接，
   * 跳转先按住，小窗里点「忍痛离开」才放行；缺省表示这次不是链接触发的守护。
   */
  target?: LeaveTarget;
  /** content 侧读到的屏幕工作区；缺省时后台退回「按文章窗口居中」 */
  screen?: ScreenHint;
}

export type GuardOpenResponse =
  | { ok: true; windowId: number }
  /** busy：已经有一个守护小窗开着，不叠加 */
  | { ok: false; reason: 'no-tab' | 'busy' | 'create-failed' };

export type DebugGuardResponse =
  | { ok: true }
  /** no-teaser：后文挑不出可引的原话，宁可不弹也不编（R01）；busy：已经有一扇窗开着 */
  | { ok: false; reason: 'no-reader' | 'no-teaser' | 'busy' | 'send-failed' };
