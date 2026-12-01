import { describe, expect, it, vi } from 'vitest';
import { MIN_DWELL_MS, createSessionTracker } from '../../src/content/session-tracker';
import type { FootprintSession } from '../../src/shared/types';

interface FakeDoc {
  visibilityState: 'visible' | 'hidden';
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
  setVisibility(next: 'visible' | 'hidden'): void;
}

function harness(startAt = 1_000_000) {
  const listeners = new Set<() => void>();
  const doc: FakeDoc = {
    visibilityState: 'visible',
    addEventListener(type, fn) {
      if (type === 'visibilitychange') listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'visibilitychange') listeners.delete(fn);
    },
    setVisibility(next) {
      doc.visibilityState = next;
      for (const fn of listeners) fn();
    },
  };
  let now = startAt;
  const ended: FootprintSession[] = [];
  const tracker = createSessionTracker({
    doc: doc as unknown as Document,
    now: () => now,
    onEnd: (session) => ended.push(session),
  });
  return {
    tracker,
    ended,
    doc,
    advance(ms: number) {
      now += ms;
    },
    at(ts: number) {
      now = ts;
    },
  };
}

const info = { contentId: 'aaaaaaaaaaaaaaaa', title: '标题', section: '科技', paragraphCount: 100 };

describe('createSessionTracker', () => {
  it('累加可见停留，收尾产出 plan §2.4 的完整字段', () => {
    const h = harness();
    h.tracker.start(info);
    h.advance(10_000);
    h.tracker.update({ progress: 0.4, paragraphCount: 100 });
    h.advance(5_000);
    h.tracker.update({ progress: 0.7, paragraphCount: 100 });
    h.tracker.end();

    expect(h.ended).toHaveLength(1);
    const session = h.ended[0];
    expect(session?.contentId).toBe(info.contentId);
    expect(session?.section).toBe('科技');
    expect(session?.dwellMs).toBe(15_000);
    expect(session?.maxProgress).toBe(0.7);
    expect(session?.paragraphsRead).toBe(70);
    expect((session?.endTs ?? 0) - (session?.startTs ?? 0)).toBe(15_000);
  });

  it('切到后台的时间不算停留', () => {
    const h = harness();
    h.tracker.start(info);
    h.advance(3_000);
    h.doc.setVisibility('hidden');
    h.advance(60_000);
    h.doc.setVisibility('visible');
    h.advance(2_000);
    h.tracker.end();
    expect(h.ended[0]?.dwellMs).toBe(5_000);
  });

  it('低于最小时长的停留不回调', () => {
    const h = harness();
    h.tracker.start(info);
    h.advance(MIN_DWELL_MS - 1);
    h.tracker.end();
    expect(h.ended).toHaveLength(0);
  });

  it('end 幂等，进度单调不减，越界进度被夹取', () => {
    const h = harness();
    h.tracker.start(info);
    h.advance(3_000);
    h.tracker.update({ progress: 0.8, paragraphCount: 10 });
    h.tracker.update({ progress: 0.2, paragraphCount: 10 });
    h.tracker.update({ progress: 3, paragraphCount: 10 });
    h.tracker.end();
    h.tracker.end();
    expect(h.ended).toHaveLength(1);
    expect(h.ended[0]?.maxProgress).toBe(1);
    expect(h.ended[0]?.paragraphsRead).toBe(10);
  });

  it('checkpoint 只报增量，end 只补差额，不重复计时', () => {
    const h = harness();
    h.tracker.start(info);
    h.advance(10_000);
    h.tracker.checkpoint();
    h.advance(5_000);
    h.tracker.end();
    expect(h.ended).toHaveLength(2);
    expect(h.ended[0]?.dwellMs).toBe(10_000);
    expect(h.ended[1]?.dwellMs).toBe(5_000);
    expect((h.ended[0]?.dwellMs ?? 0) + (h.ended[1]?.dwellMs ?? 0)).toBe(15_000);
  });

  it('多个 checkpoint 累计与 end 相加等于真实停留', () => {
    const h = harness();
    h.tracker.start(info);
    h.advance(3_000);
    h.tracker.checkpoint();
    h.advance(4_000);
    h.tracker.checkpoint();
    h.advance(5_000);
    h.tracker.end();
    expect(h.ended.map((item) => item.dwellMs)).toEqual([3_000, 4_000, 5_000]);
  });

  it('未 start 时 update/end 都是空操作，重复 start 不重置', () => {
    const h = harness();
    h.tracker.update({ progress: 0.5, paragraphCount: 10 });
    h.tracker.end();
    expect(h.ended).toHaveLength(0);

    h.tracker.start(info);
    h.advance(3_000);
    h.tracker.start({ ...info, title: '第二次' });
    h.advance(3_000);
    h.tracker.end();
    expect(h.ended[0]?.title).toBe('标题');
    expect(h.ended[0]?.dwellMs).toBe(6_000);
  });

  it('onEnd 缺省时也安全（采集开着但没人消费）', () => {
    const trackers = createSessionTracker({ doc: { visibilityState: 'visible' } as unknown as Document });
    trackers.start(info);
    expect(trackers.active).toBe(true);
    expect(() => trackers.end()).not.toThrow();
    expect(trackers.active).toBe(false);
    void vi;
  });
});
