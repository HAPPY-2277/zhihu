import { describe, expect, it } from 'vitest';
import {
  decideGuard,
  isGuardOpenResponse,
  GUARD_COOLDOWN_MS,
  GUARD_MAX_PER_ARTICLE,
  type GuardState,
} from '../../src/content/leave-guard';

const NOW = 1_800_000_000_000;

function state(overrides: Partial<GuardState> = {}): GuardState {
  return { shown: 0, gaveUp: false, lastShownAt: 0, ...overrides };
}

describe('离开守护判定', () => {
  it('首次、读到中段 → 弹', () => {
    expect(decideGuard({ now: NOW, progress: 0.4, state: state() })).toEqual({ show: true });
  });

  it('没读进去（<5%）不弹', () => {
    expect(decideGuard({ now: NOW, progress: 0.01, state: state() })).toEqual({
      show: false,
      reason: 'progress',
    });
  });

  it('读到 95% 之后放人走', () => {
    expect(decideGuard({ now: NOW, progress: 0.96, state: state() })).toEqual({
      show: false,
      reason: 'progress',
    });
  });

  it('进度非法（NaN）不弹', () => {
    expect(decideGuard({ now: NOW, progress: Number.NaN, state: state() }).show).toBe(false);
  });

  it('同一篇弹满两次后被拦', () => {
    const full = state({ shown: GUARD_MAX_PER_ARTICLE, lastShownAt: NOW - GUARD_COOLDOWN_MS - 1 });
    expect(decideGuard({ now: NOW, progress: 0.4, state: full })).toEqual({
      show: false,
      reason: 'capped',
    });
  });

  it('冷却期内不再弹，冷却结束后恢复', () => {
    const cooling = state({ shown: 1, lastShownAt: NOW - 10_000 });
    expect(decideGuard({ now: NOW, progress: 0.4, state: cooling })).toEqual({
      show: false,
      reason: 'cooling',
    });
    const ready = state({ shown: 1, lastShownAt: NOW - GUARD_COOLDOWN_MS - 1 });
    expect(decideGuard({ now: NOW, progress: 0.4, state: ready })).toEqual({ show: true });
  });

  it('点过「忍痛离开」后本篇不再打扰，且优先于其他条件', () => {
    expect(decideGuard({ now: NOW, progress: 0.4, state: state({ gaveUp: true }) })).toEqual({
      show: false,
      reason: 'gave-up',
    });
  });
});

describe('开窗响应校验', () => {
  it('成功响应要有数字 windowId', () => {
    expect(isGuardOpenResponse({ ok: true, windowId: 12 })).toBe(true);
    expect(isGuardOpenResponse({ ok: true })).toBe(false);
  });

  it('失败响应要有字符串 reason', () => {
    expect(isGuardOpenResponse({ ok: false, reason: 'busy' })).toBe(true);
    expect(isGuardOpenResponse({ ok: false })).toBe(false);
  });

  it('非对象一律不认', () => {
    expect(isGuardOpenResponse(null)).toBe(false);
    expect(isGuardOpenResponse('ok')).toBe(false);
  });
});
