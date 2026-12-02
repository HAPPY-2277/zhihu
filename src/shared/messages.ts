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
  | { ok: false; reason: 'bad-endpoint' | 'timeout' | 'http' | 'network' };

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
  | { ok: false; reason: 'bad-endpoint' | 'timeout' | 'http' | 'network' | 'empty' };
