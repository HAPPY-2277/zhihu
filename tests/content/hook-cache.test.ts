import { describe, expect, it } from 'vitest';
import type { LocalArea } from '../../src/shared/storage';
import type { Hook, HookCacheEntry } from '../../src/shared/types';
import {
  createPersistentHookCache,
  HOOK_CACHE_MAX_ENTRIES,
  HOOK_CACHE_PREFIX,
  HOOK_CACHE_TTL_MS,
  persistentCacheKey,
} from '../../src/content/hook-cache';

const CONTENT_ID = 'a1b2c3d4e5f60718';
const INNER_KEY = `${CONTENT_ID}:3`;
const NOW = 1_700_000_000_000;

function makeHook(text: string): Hook {
  return {
    schemaVersion: '0.1',
    contentId: CONTENT_ID,
    progressBucket: 3,
    strategy: 'suspense',
    text,
    anchor: { paragraphIdx: 1, quote: '原文一句' },
    source: 'template',
    createdAt: NOW,
  };
}

function makeEntry(createdAt: number, bucket = 3): HookCacheEntry {
  return { bucket, hooks: [makeHook('先说个事儿，后面的坑在这儿')], createdAt };
}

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

describe('persistentCacheKey', () => {
  it('给内部 key 加 hookCache 前缀', () => {
    expect(persistentCacheKey(INNER_KEY)).toBe(`${HOOK_CACHE_PREFIX}${INNER_KEY}`);
  });
});

describe('createPersistentHookCache', () => {
  it('未水合时内存为空，set 后 get 命中且落盘', async () => {
    const area = memoryArea();
    const cache = createPersistentHookCache({ area, now: () => NOW });
    expect(cache.get(INNER_KEY)).toBeNull();

    const entry = makeEntry(NOW);
    cache.set(INNER_KEY, entry);
    expect(cache.get(INNER_KEY)).toBe(entry);
    await Promise.resolve();
    expect(area.snapshot()[persistentCacheKey(INNER_KEY)]).toEqual(entry);
  });

  it('hydrate 装载有效条目并删除过期与结构损坏的 key', async () => {
    const area = memoryArea({
      [persistentCacheKey(INNER_KEY)]: makeEntry(NOW - 1000),
      [persistentCacheKey(`${CONTENT_ID}:4`)]: makeEntry(NOW - HOOK_CACHE_TTL_MS - 1, 4),
      [`${HOOK_CACHE_PREFIX}bad-key`]: makeEntry(NOW),
      [persistentCacheKey(`${CONTENT_ID}:5`)]: { bucket: 5, hooks: [], createdAt: NOW },
      settings: { demoMode: false },
    });
    const cache = createPersistentHookCache({ area, now: () => NOW });
    await expect(cache.hydrate()).resolves.toEqual({ loaded: 1, pruned: 3 });
    expect(cache.get(INNER_KEY)).not.toBeNull();
    expect(cache.get(`${CONTENT_ID}:4`)).toBeNull();
    expect(Object.keys(area.snapshot()).sort()).toEqual(['settings', persistentCacheKey(INNER_KEY)].sort());
  });

  it('get 遇到过期条目删内存并清盘', async () => {
    const area = memoryArea();
    const cache = createPersistentHookCache({ area, now: () => NOW });
    cache.set(INNER_KEY, makeEntry(NOW - HOOK_CACHE_TTL_MS - 1));
    expect(cache.get(INNER_KEY)).toBeNull();
    await Promise.resolve();
    expect(area.snapshot()[persistentCacheKey(INNER_KEY)]).toBeUndefined();
  });

  it('超过上限时删最旧的并清盘', async () => {
    const area = memoryArea();
    const cache = createPersistentHookCache({ area, now: () => NOW, maxEntries: 2 });
    cache.set('aaaaaaaaaaaaaaaa:1', makeEntry(NOW - 3000, 1));
    cache.set('bbbbbbbbbbbbbbbb:2', makeEntry(NOW - 2000, 2));
    cache.set('cccccccccccccccc:3', makeEntry(NOW - 1000, 3));
    expect(cache.get('aaaaaaaaaaaaaaaa:1')).toBeNull();
    expect(cache.get('bbbbbbbbbbbbbbbb:2')).not.toBeNull();
    await Promise.resolve();
    expect(area.snapshot()[persistentCacheKey('aaaaaaaaaaaaaaaa:1')]).toBeUndefined();
  });

  it('storage 不可用时不抛，只保留内存', async () => {
    const cache = createPersistentHookCache({ area: null, now: () => NOW });
    const entry = makeEntry(NOW);
    cache.set(INNER_KEY, entry);
    expect(cache.get(INNER_KEY)).toBe(entry);
    await expect(cache.hydrate()).resolves.toEqual({ loaded: 0, pruned: 0 });
  });

  it('默认上限覆盖单页 11 个桶', () => {
    expect(HOOK_CACHE_MAX_ENTRIES).toBeGreaterThanOrEqual(11);
  });
});

describe('clear（演示「重置」用）', () => {
  it('内存与盘上的缓存一起清掉，真实足迹 key 不动', async () => {
    const area = memoryArea({
      [persistentCacheKey(INNER_KEY)]: makeEntry(NOW),
      'footprints:2026-12-02': { date: '2026-12-02', sessions: [] },
    });
    const cache = createPersistentHookCache({ area, now: () => NOW });
    await cache.hydrate();
    expect(cache.get(INNER_KEY)).not.toBeNull();

    const cleared = await cache.clear();
    expect(cleared).toBeGreaterThan(0);
    expect(cache.get(INNER_KEY)).toBeNull();
    expect(Object.keys(area.snapshot()).filter((key) => key.startsWith(HOOK_CACHE_PREFIX))).toEqual([]);
    expect(area.snapshot()['footprints:2026-12-02']).toBeDefined();
  });
});

describe('clear（演示「重置」用）', () => {
  it('内存与盘上的缓存一起清掉，真实足迹 key 不动', async () => {
    const area = memoryArea({
      [persistentCacheKey(INNER_KEY)]: makeEntry(NOW),
      'footprints:2026-12-02': { date: '2026-12-02', sessions: [] },
    });
    const cache = createPersistentHookCache({ area, now: () => NOW });
    await cache.hydrate();
    expect(cache.get(INNER_KEY)).not.toBeNull();

    const cleared = await cache.clear();
    expect(cleared).toBeGreaterThan(0);
    expect(cache.get(INNER_KEY)).toBeNull();
    expect(Object.keys(area.snapshot()).filter((key) => key.startsWith(HOOK_CACHE_PREFIX))).toEqual([]);
    expect(area.snapshot()['footprints:2026-12-02']).toBeDefined();
  });
});
