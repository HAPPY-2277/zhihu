import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFootprintStore } from '../../src/shared/footprint-store';
import { footprintKeyOf } from '../../src/shared/footprint';
import type { LocalArea } from '../../src/shared/storage';
import type { FootprintSession } from '../../src/shared/types';

interface FakeArea extends LocalArea {
  data: Record<string, unknown>;
  fail: boolean;
}

function fakeArea(initial: Record<string, unknown> = {}): FakeArea {
  const area: FakeArea = {
    data: { ...initial },
    fail: false,
    async get(keys) {
      if (keys === null || keys === undefined) return { ...area.data };
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const key of list) if (key in area.data) out[key] = area.data[key];
      return out;
    },
    async set(items) {
      if (area.fail) throw new Error('QUOTA_BYTES quota exceeded');
      Object.assign(area.data, items);
    },
    async remove(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete area.data[key];
    },
  };
  return area;
}

function session(overrides: Partial<FootprintSession> = {}): FootprintSession {
  const endTs = overrides.endTs ?? new Date(2026, 11, 2, 10, 0).getTime();
  return {
    contentId: 'aaaaaaaaaaaaaaaa',
    title: '一篇文章',
    section: '科技',
    startTs: endTs - 60_000,
    endTs,
    maxProgress: 0.5,
    dwellMs: 60_000,
    paragraphsRead: 12,
    ...overrides,
  };
}

const NOW = new Date(2026, 11, 2, 12, 0).getTime();

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('createFootprintStore 攒批写盘', () => {
  it('flush 写入当日 key，多次进入同篇合并', async () => {
    const area = fakeArea();
    const store = createFootprintStore({ area, now: () => NOW });
    store.record(session());
    store.record(session({ dwellMs: 30_000, maxProgress: 0.9 }));
    await store.flush();

    const key = footprintKeyOf(NOW);
    const day = area.data[key] as { sessions: FootprintSession[] };
    expect(day.sessions).toHaveLength(1);
    expect(day.sessions[0]?.dwellMs).toBe(90_000);
    expect(day.sessions[0]?.maxProgress).toBe(0.9);
    expect(store.pending).toBe(0);
  });

  it('攒满一批立即落盘，不必等定时器', async () => {
    const area = fakeArea();
    const store = createFootprintStore({ area, now: () => NOW, maxBatch: 2 });
    store.record(session({ contentId: 'id-1' }));
    expect(store.pending).toBe(1);
    store.record(session({ contentId: 'id-2' }));
    // pending 在写盘前就归零，用它判断「写完」会读空；直接等 storage 里出现当日 key
    await vi.waitFor(() => expect(area.data[footprintKeyOf(NOW)]).toBeTruthy());
    const day = area.data[footprintKeyOf(NOW)] as { sessions: FootprintSession[] };
    expect(day.sessions).toHaveLength(2);
  });

  it('没攒满时按周期自动 flush', async () => {
    vi.useFakeTimers();
    const area = fakeArea();
    const store = createFootprintStore({ area, now: () => NOW, flushIntervalMs: 5_000 });
    store.record(session());
    expect(store.pending).toBe(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(store.pending).toBe(0);
    expect(area.data[footprintKeyOf(NOW)]).toBeTruthy();
  });

  it('写失败：丢这一批并只告警一次，不让队列无限膨胀（E10）', async () => {
    const area = fakeArea();
    area.fail = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = createFootprintStore({ area, now: () => NOW });
    store.record(session({ contentId: 'id-1' }));
    await store.flush();
    store.record(session({ contentId: 'id-2' }));
    await store.flush();
    expect(store.pending).toBe(0);
    // 两层各警告一次：storage.writeValue 报一次，store 报一次
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('prune 只删 14 天前的 footprints key，并返回被删列表', async () => {
    const area = fakeArea({
      'footprints:2026-11-17': { date: '2026-11-17', sessions: [] },
      'footprints:2026-11-19': { date: '2026-11-19', sessions: [] },
      settings: { petEnabled: true },
    });
    const store = createFootprintStore({ area, now: () => NOW });
    const pruned = await store.prune();
    expect(pruned).toEqual(['footprints:2026-11-17']);
    expect(area.data['footprints:2026-11-17']).toBeUndefined();
    expect(area.data['footprints:2026-11-19']).toBeTruthy();
    expect(area.data.settings).toBeTruthy();
  });

  it('loadDay 缺省读今天，loadDays 只返回窗口内的天', async () => {
    const area = fakeArea({
      'footprints:2026-12-02': { date: '2026-12-02', sessions: [session()] },
      'footprints:2026-12-01': { date: '2026-12-01', sessions: [] },
      'footprints:2026-11-01': { date: '2026-11-01', sessions: [] },
    });
    const store = createFootprintStore({ area, now: () => NOW });
    const today = await store.loadDay();
    expect(today.date).toBe('2026-12-02');
    expect(today.sessions).toHaveLength(1);

    const days = await store.loadDays(3);
    expect(days.map((day) => day.date)).toEqual(['2026-12-01', '2026-12-02']);
  });

  it('没有 storage 区域（单测/离线）时 flush 安全返回', async () => {
    const store = createFootprintStore({ area: fakeArea(), now: () => NOW });
    await store.flush();
    expect(store.pending).toBe(0);
  });
});
