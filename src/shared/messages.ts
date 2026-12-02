// content ↔ popup / background 的消息协议（docs/p1-division.md §3.2）。
// 只传可序列化快照，不共享可变状态。

import type { HookSource, IneligibleReason, OutboundPayload, PetState, ReaderSnapshot } from './types';

export const MSG_GET_STATE = 'zhpet:get-state';
export const MSG_NAVIGATION = 'zhpet:navigation';
/** 调试面板逐个点按六态（验收 2-1）；只切换展示态，不伪造阅读行为参与评分 */
export const MSG_DEBUG_STATE = 'zhpet:debug-state';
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

export interface GetStateRequest {
  type: typeof MSG_GET_STATE;
}

export interface NavigationNotice {
  type: typeof MSG_NAVIGATION;
  url: string;
}

export interface DebugStateRequest {
  type: typeof MSG_DEBUG_STATE;
  state: PetState;
}

export type GetStateResponse =
  | {
      ok: true;
      snapshot: ReaderSnapshot;
      /** 当前桌宠状态；未挂桌宠时缺省（2-1 判定用） */
      pet?: PetState;
      /** 最近一次引子的展示信息，不含正文（调试面板与机器取数用） */
      hook?: { text: string; source: HookSource; cached: boolean };
    }
  | { ok: false; reason: IneligibleReason | 'not-ready' };

export type DebugStateResponse = { ok: true; pet: PetState } | { ok: false; reason: 'no-pet' };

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
