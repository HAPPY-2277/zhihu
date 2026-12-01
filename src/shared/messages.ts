// content ↔ popup / background 的消息协议（docs/p1-division.md §3.2）。
// 只传可序列加速照，不共享可变状态。

import type { IneligibleReason, PetState, ReaderSnapshot } from './types';

export const MSG_GET_STATE = 'zhpet:get-state';
export const MSG_NAVIGATION = 'zhpet:navigation';
/** 调试面板逐个点按六态（验收 2-1）；只切换展示态，不伪造阅读行为参与评分 */
export const MSG_DEBUG_STATE = 'zhpet:debug-state';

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
    }
  | { ok: false; reason: IneligibleReason | 'not-ready' };

export type DebugStateResponse = { ok: true; pet: PetState } | { ok: false; reason: 'no-pet' };
