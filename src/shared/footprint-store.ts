import type { FootprintDay, FootprintSession } from './types';
import {
  FOOTPRINT_PREFIX,
  dayKeyOf,
  footprintKeyOf,
  isFootprintKey,
  mergeSession,
  parseFootprintDay,
  pruneFootprintKeys,
} from './footprint';
import { readAll, readValue, removeKeys, writeValue, type LocalArea } from './storage';

/**
 * 足迹写盘层（T4-2 / E10）：内存攒批 + 定时 flush，启动时清 14 天前的 key。
 * 不把 storage 当数据库：只做「读一日 → 合并 → 写回」，没有索引也没有事务。
 */

export const FLUSH_INTERVAL_MS = 5_000;
export const FLUSH_BATCH_SIZE = 20;

export interface FootprintStoreOptions {
  area: LocalArea;
  now?: () => number;
  flushIntervalMs?: number;
  maxBatch?: number;
  ttlDays?: number;
}

export interface FootprintStore {
  /** 入队一条会话；满一批立刻落盘，否则最多等一个 flush 周期 */
  record(session: FootprintSession): void;
  /** 立即落盘（页面卸载、pagehide 时强制调用） */
  flush(): Promise<void>;
  /** 启动清理：删掉 14 天前的 key，返回被删的 key */
  prune(): Promise<string[]>;
  /** 读某一天（dashboard 用）；缺省为「今天」 */
  loadDay(date?: string): Promise<FootprintDay>;
  /** 读区间内的所有天（dashboard 用） */
  loadDays(days: number): Promise<FootprintDay[]>;
  readonly pending: number;
}

function dateOfKey(key: string): string {
  return key.slice(FOOTPRINT_PREFIX.length);
}

export function createFootprintStore(options: FootprintStoreOptions): FootprintStore {
  const { area } = options;
  const now = options.now ?? (() => Date.now());
  const flushIntervalMs = options.flushIntervalMs ?? FLUSH_INTERVAL_MS;
  const maxBatch = options.maxBatch ?? FLUSH_BATCH_SIZE;
  const ttlDays = options.ttlDays ?? 14;

  const queue: FootprintSession[] = [];
  let timer = 0;
  let flushing = false;
  let warned = false;

  const clearTimer = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
  };

  const schedule = (): void => {
    if (timer || queue.length === 0) return;
    timer = setTimeout(() => {
      timer = 0;
      void flush();
    }, flushIntervalMs) as unknown as number;
  };

  async function writeBatch(batch: FootprintSession[]): Promise<boolean> {
    const byDate = new Map<string, FootprintSession[]>();
    for (const session of batch) {
      const date = footprintKeyOf(session.endTs);
      const list = byDate.get(date);
      if (list) list.push(session);
      else byDate.set(date, [session]);
    }
    let allOk = true;
    for (const [key, sessions] of byDate) {
      const current = await readValue(area, key);
      let day = parseFootprintDay(current, dateOfKey(key));
      for (const session of sessions) day = mergeSession(day, session);
      const ok = await writeValue(area, key, day);
      if (!ok) allOk = false;
    }
    return allOk;
  }

  async function flush(): Promise<void> {
    clearTimer();
    if (flushing || queue.length === 0) return;
    flushing = true;
    const batch = queue.splice(0, queue.length);
    try {
      const ok = await writeBatch(batch);
      // 写失败（配额/权限）不回灌：内存里重试只会让队列无限膨胀，宁可丢这一批并明确告警
      if (!ok && !warned) {
        warned = true;
        console.warn('[zhpet] 足迹写入失败，已丢弃一批会话');
      }
    } finally {
      flushing = false;
      if (queue.length > 0) schedule();
    }
  }

  return {
    get pending() {
      return queue.length;
    },
    record(session) {
      if (!session.contentId) return;
      queue.push(session);
      if (queue.length >= maxBatch) {
        void flush();
        return;
      }
      schedule();
    },
    flush,
    async prune() {
      const all = await readAll(area);
      if (!all) return [];
      const stale = pruneFootprintKeys(Object.keys(all), now(), ttlDays);
      if (stale.length === 0) return [];
      await removeKeys(area, stale);
      return stale;
    },
    async loadDay(date) {
      const day = date ?? dayKeyOf(now());
      const raw = await readValue(area, `${FOOTPRINT_PREFIX}${day}`);
      return parseFootprintDay(raw, day);
    },
    async loadDays(days) {
      const all = await readAll(area);
      if (!all) return [];
      const cutoff = now() - Math.max(0, days - 1) * 86_400_000;
      return Object.entries(all)
        .filter(([key]) => isFootprintKey(key))
        .map(([key, value]) => parseFootprintDay(value, dateOfKey(key)))
        .filter((day) => new Date(`${day.date}T00:00:00`).getTime() >= cutoff)
        .sort((a, b) => a.date.localeCompare(b.date));
    },
  };
}
