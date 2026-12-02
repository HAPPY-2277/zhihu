/**
 * T3-6 引子缓存落盘层（plan §2.3 第 6 步）。
 *
 * 两个约束决定了实现形态：
 * - 命中必须 ≤200ms 且发生在模型调用之前：因此 memory 是同步快路径，chrome.storage 在
 *   bootstrap 时一次性水合（`hookCache:*` 前缀），运行时 get 不碰异步存储。
 * - storage 无索引无事务（E10）：只用 key 前缀 + 逐条过期判断，不做扫描以外的查询。
 *
 * 契约 key（docs/contracts.md §3）：`hookCache:<contentId>:<bucket>`，桶 = floor(p*10)。
 * 数据 14 天过期（与 §0.7 本地留存口径一致），超期在水合时删除，不留在盘上。
 */
import type { HookCacheEntry } from '../shared/types';
import { readAll, removeKeys, writeValue, type LocalArea } from '../shared/storage';
import type { HookCache } from './hook';

export const HOOK_CACHE_PREFIX = 'hookCache:';
export const HOOK_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
/** 单页最多 11 个桶；200 条覆盖十几篇文章，超过说明 key 拼错或长期未清理 */
export const HOOK_CACHE_MAX_ENTRIES = 200;

export interface HookCacheHydration {
  loaded: number;
  pruned: number;
}

export interface PersistentHookCache extends HookCache {
  /** bootstrap 时调用一次：把盘上条目读进内存，顺手删过期与损坏项 */
  hydrate(): Promise<HookCacheHydration>;
  /** 清空内存与盘上缓存（演示「重置」用）：返回删掉的条目数 */
  clear(): Promise<number>;
}

export interface PersistentHookCacheOptions {
  area: LocalArea | null;
  now?: () => number;
  ttlMs?: number;
  maxEntries?: number;
}

/** 缓存内部 key（`contentId:bucket`）→ 存储 key（`hookCache:contentId:bucket`） */
export function persistentCacheKey(innerKey: string): string {
  return `${HOOK_CACHE_PREFIX}${innerKey}`;
}

function parseCacheKey(storageKey: string): string | null {
  if (!storageKey.startsWith(HOOK_CACHE_PREFIX)) return null;
  const inner = storageKey.slice(HOOK_CACHE_PREFIX.length);
  const split = inner.lastIndexOf(':');
  if (split <= 0) return null;
  const contentId = inner.slice(0, split);
  const bucket = Number(inner.slice(split + 1));
  if (!/^[0-9a-f]{16}$/i.test(contentId) || !Number.isInteger(bucket) || bucket < 0 || bucket > 10) return null;
  return inner;
}

/** 盘上数据可能来自旧版本或被手改，逐条按结构校验，宁可丢弃也不把脏数据喂给门禁 */
function parseEntry(value: unknown, bucket: number): HookCacheEntry | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Partial<HookCacheEntry>;
  if (typeof record.createdAt !== 'number' || !Number.isFinite(record.createdAt)) return null;
  if (!Array.isArray(record.hooks) || record.hooks.length === 0) return null;
  const hooks = record.hooks.filter((item) => {
    if (typeof item !== 'object' || item === null) return false;
    const hook = item as { text?: unknown; strategy?: unknown };
    return typeof hook.text === 'string' && hook.text.length > 0 && typeof hook.strategy === 'string';
  });
  if (hooks.length === 0) return null;
  return { bucket, hooks, createdAt: record.createdAt };
}

export function createPersistentHookCache(options: PersistentHookCacheOptions): PersistentHookCache {
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? HOOK_CACHE_TTL_MS;
  const maxEntries = options.maxEntries ?? HOOK_CACHE_MAX_ENTRIES;
  const memory = new Map<string, HookCacheEntry>();

  const expired = (entry: HookCacheEntry): boolean => now() - entry.createdAt > ttlMs;

  /** 超量时删最旧的；返回被删的存储 key，交给 removeKeys 一并清盘 */
  function trim(): string[] {
    const dropped: string[] = [];
    if (memory.size <= maxEntries) return dropped;
    const ordered = [...memory.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt);
    for (const [innerKey] of ordered.slice(0, memory.size - maxEntries)) {
      memory.delete(innerKey);
      dropped.push(persistentCacheKey(innerKey));
    }
    return dropped;
  }

  return {
    get(innerKey) {
      const entry = memory.get(innerKey) ?? null;
      if (!entry) return null;
      if (!expired(entry)) return entry;
      memory.delete(innerKey);
      void removeKeys(options.area, [persistentCacheKey(innerKey)]);
      return null;
    },

    set(innerKey, entry) {
      memory.set(innerKey, entry);
      const dropped = trim();
      // 写盘失败只影响跨页复用，不阻塞本次出文案（E10：按失败处理即可，不假设成功）
      void writeValue(options.area, persistentCacheKey(innerKey), entry);
      void removeKeys(options.area, dropped);
    },

    async hydrate() {
      const all = await readAll(options.area);
      const staleKeys: string[] = [];
      let loaded = 0;
      for (const [storageKey, value] of Object.entries(all)) {
        if (!storageKey.startsWith(HOOK_CACHE_PREFIX)) continue;
        const innerKey = parseCacheKey(storageKey);
        const bucket = innerKey ? Number(innerKey.slice(innerKey.lastIndexOf(':') + 1)) : -1;
        const entry = bucket >= 0 ? parseEntry(value, bucket) : null;
        if (!innerKey || !entry || expired(entry)) {
          staleKeys.push(storageKey);
          continue;
        }
        memory.set(innerKey, entry);
        loaded += 1;
      }
      const dropped = trim();
      await removeKeys(options.area, [...staleKeys, ...dropped]);
      return { loaded, pruned: staleKeys.length + dropped.length };
    },

    async clear() {
      const count = memory.size;
      memory.clear();
      const all = await readAll(options.area);
      const keys = Object.keys(all).filter((key) => key.startsWith(HOOK_CACHE_PREFIX));
      await removeKeys(options.area, keys);
      return count + keys.length;
    },
  };
}
