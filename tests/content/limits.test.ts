import { describe, expect, it } from 'vitest';
import type { LocalArea } from '../../src/shared/storage';
import {
  createHookLimitStore,
  EMPTY_LIMIT_STATE,
  evaluateHookLimit,
  GLOBAL_COOLDOWN_MS,
  LIMIT_RETENTION_MS,
  parseHookLimitState,
  PER_CONTENT_MAX,
  pruneHookLimits,
  recordHookShown,
  type HookLimitState,
} from '../../src/content/limits';

const CONTENT_ID = 'a1b2c3d4e5f60718';
const NOW = 1_700_000_000_000;

function memoryArea(initial: Record<string, unknown> = {}): LocalArea & { snapshot(): Record<string, unknown> } {
  const data = new Map(Object.entries(initial));
  return {
    snapshot: () => Object.fromEntries(data.entries()),
    async get(keys) {
      if (keys === null || keys === undefined) return Object.fromEntries(data.entries());
      const list = typeof keys === 'string' ? [keys] : keys;
      const out: Record<string, unknown> = {};
      for (const key of list) if (data.has(key)) out[key] = data.get(key);
      return out;
    },
    async set(items) {
      for (const [key, value] of Object.entries(items)) data.set(key, value);
    },
    async remove(keys) {
      for (const key of typeof keys === 'string' ? [keys] : keys) data.delete(key);
    },
  };
}

describe('evaluateHookLimit', () => {
  it('从未展示时放行', () => {
    expect(evaluateHookLimit(EMPTY_LIMIT_STATE, CONTENT_ID, NOW)).toEqual({ allowed: true, reason: 'ok', count: 0 });
  });

  it('冷却期满后单篇第 2 次放行', () => {
    const state: HookLimitState = { byContent: { [CONTENT_ID]: { count: 1, lastAt: NOW } }, lastShownAt: NOW };
    expect(evaluateHookLimit(state, CONTENT_ID, NOW + GLOBAL_COOLDOWN_MS)).toEqual({ allowed: true, reason: 'ok', count: 1 });
  });

  it('冷却期内同一篇也不出第 2 条（30 分钟内不连着说）', () => {
    const state: HookLimitState = { byContent: { [CONTENT_ID]: { count: 1, lastAt: NOW } }, lastShownAt: NOW };
    expect(evaluateHookLimit(state, CONTENT_ID, NOW + 1000)).toEqual({
      allowed: false,
      reason: 'global-cooldown',
      count: 1,
    });
  });

  it('单篇第 3 次被拦（3-10）', () => {
    const state: HookLimitState = {
      byContent: { [CONTENT_ID]: { count: PER_CONTENT_MAX, lastAt: NOW } },
      lastShownAt: NOW,
    };
    expect(evaluateHookLimit(state, CONTENT_ID, NOW + GLOBAL_COOLDOWN_MS * 2)).toEqual({
      allowed: false,
      reason: 'per-content',
      count: 2,
    });
  });

  it('30 分钟冷却期内换一篇也拦', () => {
    const state: HookLimitState = { byContent: {}, lastShownAt: NOW - 1000 };
    expect(evaluateHookLimit(state, 'ffffffffffffffff', NOW + GLOBAL_COOLDOWN_MS - 1001)).toEqual({
      allowed: false,
      reason: 'global-cooldown',
      count: 0,
    });
  });

  it('冷却期满 30 分钟即放行', () => {
    const state: HookLimitState = { byContent: {}, lastShownAt: NOW };
    expect(evaluateHookLimit(state, CONTENT_ID, NOW + GLOBAL_COOLDOWN_MS)).toEqual({ allowed: true, reason: 'ok', count: 0 });
  });
});

describe('recordHookShown', () => {
  it('计数加一并刷新最近展示时间，不改原对象', () => {
    const before: HookLimitState = { byContent: {}, lastShownAt: 0 };
    const first = recordHookShown(before, CONTENT_ID, NOW);
    expect(first).toEqual({ byContent: { [CONTENT_ID]: { count: 1, lastAt: NOW } }, lastShownAt: NOW });
    expect(before).toEqual(EMPTY_LIMIT_STATE);

    const second = recordHookShown(first, CONTENT_ID, NOW + 1000);
    expect(second.byContent[CONTENT_ID]).toEqual({ count: 2, lastAt: NOW + 1000 });
    expect(second.lastShownAt).toBe(NOW + 1000);
    expect(first.byContent[CONTENT_ID]?.count).toBe(1);
  });
});

describe('pruneHookLimits', () => {
  it('丢弃超过保留期的文章计数，保留新鲜的', () => {
    const state: HookLimitState = {
      byContent: { old: { count: 1, lastAt: NOW - LIMIT_RETENTION_MS - 1 }, fresh: { count: 1, lastAt: NOW } },
      lastShownAt: NOW,
    };
    expect(pruneHookLimits(state, NOW)).toEqual({ byContent: { fresh: { count: 1, lastAt: NOW } }, lastShownAt: NOW });
  });

  it('无需清理时返回原对象，避免无谓写盘', () => {
    const state: HookLimitState = { byContent: { fresh: { count: 1, lastAt: NOW } }, lastShownAt: NOW };
    expect(pruneHookLimits(state, NOW)).toBe(state);
  });
});

describe('parseHookLimitState', () => {
  it('脏数据回落到空状态', () => {
    expect(parseHookLimitState(undefined)).toEqual(EMPTY_LIMIT_STATE);
    expect(parseHookLimitState('nope')).toEqual(EMPTY_LIMIT_STATE);
  });

  it('逐项校验：负数归零并取整，坏条目丢弃', () => {
    const parsed = parseHookLimitState({
      byContent: {
        a: { count: -3.7, lastAt: NOW },
        b: { count: 'x', lastAt: NOW },
        c: { count: 2 },
        d: { count: 1.9, lastAt: NOW },
      },
      lastShownAt: 'bad',
    });
    expect(parsed).toEqual({
      byContent: { a: { count: 0, lastAt: NOW }, d: { count: 1, lastAt: NOW } },
      lastShownAt: 0,
    });
  });
});

describe('createHookLimitStore', () => {
  it('load 读盘并清掉过期项，顺手写回', async () => {
    const area = memoryArea({
      hookLimits: {
        byContent: { old: { count: 2, lastAt: NOW - LIMIT_RETENTION_MS - 1 }, fresh: { count: 1, lastAt: NOW } },
        lastShownAt: NOW,
      },
    });
    const store = createHookLimitStore(area, () => NOW);
    await expect(store.load()).resolves.toEqual({ byContent: { fresh: { count: 1, lastAt: NOW } }, lastShownAt: NOW });
    expect((area.snapshot().hookLimits as HookLimitState).byContent).toEqual({ fresh: { count: 1, lastAt: NOW } });
  });

  it('存储不可用时按空状态处理', async () => {
    const store = createHookLimitStore(null);
    await expect(store.load()).resolves.toEqual(EMPTY_LIMIT_STATE);
    await expect(store.save(EMPTY_LIMIT_STATE)).resolves.toBe(false);
  });

  it('save 落盘后能被下一次 load 读到', async () => {
    const area = memoryArea();
    const store = createHookLimitStore(area, () => NOW);
    const state = recordHookShown(EMPTY_LIMIT_STATE, CONTENT_ID, NOW);
    await expect(store.save(state)).resolves.toBe(true);
    await expect(store.load()).resolves.toEqual(state);
  });
});
