// content ↔ popup / background 的消息协议（docs/p1-division.md §3.2）。
// 只传可序列加速照，不共享可变状态。

import type { IneligibleReason, ReaderSnapshot } from './types';

export const MSG_GET_STATE = 'zhpet:get-state';
export const MSG_NAVIGATION = 'zhpet:navigation';

export interface GetStateRequest {
  type: typeof MSG_GET_STATE;
}

export interface NavigationNotice {
  type: typeof MSG_NAVIGATION;
  url: string;
}

export type GetStateResponse =
  | { ok: true; snapshot: ReaderSnapshot }
  | { ok: false; reason: IneligibleReason | 'not-ready' };
