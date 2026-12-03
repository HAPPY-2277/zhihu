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

/** 代理侧的三个动作，各自独立超时（plan §2.3 第 2/3/5 步） */
export type HookRequestAction = 'tension' | 'generate' | 'rewrite';

export interface HookRequest {
  type: typeof MSG_HOOK_REQUEST;
  endpoint: string;
  action: HookRequestAction;
  payload: OutboundPayload;
}

export type HookRequestResponse =
  | { ok: true; data: unknown }
  | { ok: false; reason: 'bad-endpoint' | 'timeout' | 'http' | 'network' };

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
