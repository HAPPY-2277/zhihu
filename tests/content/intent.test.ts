import { describe, expect, it } from 'vitest';
import {
  BLUR_MIN_MS,
  BOTTOM_PROGRESS,
  EXIT_SPEED_PX_PER_S,
  HIDDEN_MIN_MS,
  INTENT_COOLDOWN_MS,
  INTENT_THRESHOLD,
  REWIND_WINDOW_MS,
  SIGNAL_WEIGHTS,
  createIntentTracker,
  pointerSpeed,
  type IntentEvent,
  type IntentTracker,
} from '../../src/content/intent';
import { INTENT_SEQUENCES } from '../fixtures/intent-sequences';
import { replaySequence } from '../support/intent-replay';

describe('意图权重表', () => {
  it('逐条对上 plan §2.2', () => {
    expect(SIGNAL_WEIGHTS).toEqual({
      mouseout: 0.35,
      hidden: 0.3,
      rewind: 0.3,
      bottom: 0.25,
      stall: 0.2,
      blur: 0.15,
    });
  });

  it('任一单信号都不足阈值——规格是有意的，不是漏洞', () => {
    for (const weight of Object.values(SIGNAL_WEIGHTS)) {
      expect(weight).toBeLessThan(INTENT_THRESHOLD);
    }
  });
});

describe('单信号判定', () => {
  const feed = (events: IntentEvent[]): IntentTracker => {
    const tracker = createIntentTracker();
    for (const event of events) tracker.observe(event);
    return tracker;
  };

  it('只滚到底只加 0.25', () => {
    const tracker = feed([{ kind: 'progress', ts: 1000, progress: BOTTOM_PROGRESS }]);
    const decision = tracker.evaluate(1000);
    expect(decision.score).toBe(0.25);
    expect(decision.triggered).toBe(false);
  });

  it('到底后停在底部不会反复加分（窗口内同信号只计一次）', () => {
    const tracker = createIntentTracker();
    for (let i = 0; i < 10; i += 1) {
      tracker.observe({ kind: 'progress', ts: 1000 + i * 100, progress: 0.99 });
    }
    expect(tracker.evaluate(2000).score).toBe(0.25);
  });

  it('mouseout 边界：y=2 且 900px/s 计分，y=3 或 800px/s 不计', () => {
    const atEdge = feed([{ kind: 'mouseout', ts: 1000, y: 2, speed: 900 }]);
    expect(atEdge.evaluate(1000).signals).toContain('mouseout');

    const tooLow = feed([{ kind: 'mouseout', ts: 1000, y: 3, speed: 900 }]);
    expect(tooLow.evaluate(1000).score).toBe(0);

    const tooSlow = feed([{ kind: 'mouseout', ts: 1000, y: 1, speed: EXIT_SPEED_PX_PER_S }]);
    expect(tooSlow.evaluate(1000).score).toBe(0);
  });

  it('停滞但已在底部不计分（到底的人不是被卡住）', () => {
    const tracker = feed([{ kind: 'stall', ts: 1000, atBottom: true }]);
    expect(tracker.evaluate(1000).score).toBe(0);
  });

  it('hidden 不满 2s 不计分，满 2s 计 0.30', () => {
    const short = createIntentTracker();
    short.observe({ kind: 'visibility', ts: 0, state: 'hidden' });
    short.observe({ kind: 'visibility', ts: HIDDEN_MIN_MS - 100, state: 'visible' });
    expect(short.evaluate(HIDDEN_MIN_MS).score).toBe(0);

    const long = createIntentTracker();
    long.observe({ kind: 'visibility', ts: 0, state: 'hidden' });
    expect(long.tick(HIDDEN_MIN_MS).score).toBe(0.3);
  });

  it('blur 满 5s 计 0.15；切后台期间不再重复计 blur', () => {
    const blur = createIntentTracker();
    blur.observe({ kind: 'focus', ts: 0, state: 'blur' });
    expect(blur.tick(BLUR_MIN_MS - 100).score).toBe(0);
    expect(blur.tick(BLUR_MIN_MS).score).toBe(0.15);

    const hidden = createIntentTracker();
    hidden.observe({ kind: 'visibility', ts: 0, state: 'hidden' });
    hidden.observe({ kind: 'focus', ts: 0, state: 'blur' });
    hidden.observe({ kind: 'visibility', ts: 5000, state: 'visible' });
    expect(hidden.evaluate(6000).signals).not.toContain('blur');
  });

  it('窗口重新获得焦点后不再累计 blur（用户回来了）', () => {
    const tracker = createIntentTracker();
    tracker.observe({ kind: 'focus', ts: 0, state: 'blur' });
    tracker.observe({ kind: 'focus', ts: 3000, state: 'focus' });
    expect(tracker.tick(10_000).score).toBe(0);
  });

  it('回退超过 3s 窗口不计', () => {    const inWindow = createIntentTracker();
    inWindow.observe({ kind: 'progress', ts: 0, progress: 0.62 });
    inWindow.observe({ kind: 'progress', ts: REWIND_WINDOW_MS, progress: 0.03 });
    expect(inWindow.evaluate(REWIND_WINDOW_MS).signals).toContain('rewind');

    const late = createIntentTracker();
    late.observe({ kind: 'progress', ts: 0, progress: 0.62 });
    late.observe({ kind: 'progress', ts: REWIND_WINDOW_MS + 100, progress: 0.03 });
    expect(late.evaluate(REWIND_WINDOW_MS + 100).signals).not.toContain('rewind');
  });
});

describe('组合与约束', () => {
  it('硬信号 + 到底 = 0.60，触发', () => {
    const tracker = createIntentTracker();
    tracker.observe({ kind: 'mouseout', ts: 1000, y: 1, speed: 1200 });
    const decision = tracker.observe({ kind: 'progress', ts: 2000, progress: 0.99 });
    expect(decision.score).toBe(0.6);
    expect(decision.hard).toBe(true);
    expect(decision.triggered).toBe(true);
  });

  it('软信号凑到 0.60 但无硬信号，MUST NOT 触发（3-2）', () => {
    const tracker = createIntentTracker();
    tracker.observe({ kind: 'focus', ts: 0, state: 'blur' });
    tracker.observe({ kind: 'stall', ts: 4000, atBottom: false });
    tracker.observe({ kind: 'progress', ts: 4500, progress: 0.99 });
    const decision = tracker.tick(5000);
    expect(decision.score).toBe(0.6);
    expect(decision.hard).toBe(false);
    expect(decision.triggered).toBe(false);
  });

  it('冷却 30s 内再满足条件也不触发，冷却结束后放行', () => {
    const tracker = createIntentTracker();
    const combo = (base: number): boolean => {
      tracker.observe({ kind: 'mouseout', ts: base, y: 1, speed: 1500 });
      return tracker.observe({ kind: 'progress', ts: base + 500, progress: 0.99 }).triggered;
    };
    expect(combo(0)).toBe(true);
    expect(combo(10_000)).toBe(false);
    expect(combo(INTENT_COOLDOWN_MS + 5000)).toBe(true);
  });

  it('触发后清空窗口，残留信号不会在冷却结束瞬间再打一次', () => {
    const tracker = createIntentTracker();
    tracker.observe({ kind: 'progress', ts: 0, progress: 0.99 });
    expect(tracker.observe({ kind: 'mouseout', ts: 1000, y: 1, speed: 1500 }).triggered).toBe(true);
    expect(tracker.evaluate(1000).score).toBe(0);
  });

  it('reset 清空全部状态', () => {
    const tracker = createIntentTracker();
    tracker.observe({ kind: 'mouseout', ts: 0, y: 1, speed: 1500 });
    tracker.observe({ kind: 'progress', ts: 500, progress: 0.99 });
    tracker.reset();
    const decision = tracker.evaluate(1000);
    expect(decision.score).toBe(0);
    expect(decision.firedAt).toBeNull();
  });
});

describe('pointerSpeed', () => {
  it('按位移与时间差折算 px/s', () => {
    expect(pointerSpeed({ x: 100, y: 300, ts: 0 }, { x: 100, y: 220, ts: 100 })).toBe(800);
  });

  it('时间差为 0 或负值返回 0，不产生 Infinity', () => {
    expect(pointerSpeed({ x: 0, y: 0, ts: 100 }, { x: 10, y: 10, ts: 100 })).toBe(0);
    expect(pointerSpeed({ x: 0, y: 0, ts: 200 }, { x: 10, y: 10, ts: 100 })).toBe(0);
  });
});

describe('20 段构造序列离线回放（3-1 / 3-2）', () => {
  const positives = INTENT_SEQUENCES.filter((sequence) => sequence.expectCount > 0);
  const negatives = INTENT_SEQUENCES.filter((sequence) => sequence.expectCount === 0);

  it('序列规模为 20 段，正负例标注完整', () => {
    expect(INTENT_SEQUENCES).toHaveLength(20);
    expect(positives.length).toBe(12);
    expect(negatives.length).toBe(8);
  });

  it('逐条回放结果与期望一致', () => {
    const mismatched = INTENT_SEQUENCES.filter((sequence) => {
      const result = replaySequence(sequence);
      return result.triggerTs.length !== sequence.expectCount;
    }).map((sequence) => ({
      id: sequence.id,
      note: sequence.note,
      expected: sequence.expectCount,
      actual: replaySequence(sequence).triggerTs.length,
    }));
    expect(mismatched).toEqual([]);
  });

  it('命中率 ≥85%、误报率 ≤15%，并打印逐条取数', () => {
    const rows = INTENT_SEQUENCES.map((sequence) => {
      const result = replaySequence(sequence);
      return {
        id: sequence.id,
        expected: sequence.expectCount,
        actual: result.triggerTs.length,
        maxScore: result.maxScore,
        peakSignals: result.peakSignals.join('+') || '-',
        note: sequence.note,
      };
    });

    const hit = rows.filter((row) => row.expected > 0 && row.actual > 0).length;
    const miss = rows.filter((row) => row.expected > 0 && row.actual === 0).length;
    const falsePositive = rows.filter((row) => row.expected === 0 && row.actual > 0).length;
    const hitRate = hit / (hit + miss);
    const falsePositiveRate = falsePositive / negatives.length;

    // 逐条落盘给 docs/evidence/P3 用；断言与打印用同一份数据，避免「报告好看、门禁放水」
    console.log('[intent-replay] id | expect | actual | maxScore | signals | note');
    for (const row of rows) {
      console.log(
        `[intent-replay] ${row.id} | ${row.expected} | ${row.actual} | ${row.maxScore.toFixed(2)} | ${row.peakSignals} | ${row.note}`,
      );
    }
    console.log(
      `[intent-replay] hit=${hit}/${hit + miss} (${(hitRate * 100).toFixed(1)}%) fp=${falsePositive}/${negatives.length} (${(falsePositiveRate * 100).toFixed(1)}%)`,
    );

    expect(hitRate).toBeGreaterThanOrEqual(0.85);
    expect(falsePositiveRate).toBeLessThanOrEqual(0.15);
  });

  it('反例 N3/N4 确实把分数攒过阈值，说明拦住它们的是硬约束而不是分数不够', () => {
    for (const id of ['N3', 'N4']) {
      const sequence = INTENT_SEQUENCES.find((item) => item.id === id);
      expect(sequence).toBeDefined();
      const result = replaySequence(sequence!);
      expect(result.maxScore).toBeGreaterThanOrEqual(INTENT_THRESHOLD);
      expect(result.triggerTs).toEqual([]);
    }
  });

  it('时间抖动 ±250ms、速度抖动 ±100px/s 后结论仍然稳定（不靠卡阈值）', () => {
    // 固定种子，保证换机器复跑同一批变体；抖动幅度小于所有判定的最小余量
    let seed = 20261201;
    const random = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };

    const unstable: Array<{ id: string; expected: number; got: number[] }> = [];
    const variants = 20;

    for (const sequence of INTENT_SEQUENCES) {
      for (let round = 0; round < variants; round += 1) {
        const jittered = {
          ...sequence,
          events: sequence.events.map((event) => {
            const ts = Math.round(event.ts + (random() - 0.5) * 500);
            if (event.kind === 'mouseout') {
              return { ...event, ts, speed: Math.round(event.speed + (random() - 0.5) * 200) };
            }
            return { ...event, ts };
          }),
        };
        const got = replaySequence(jittered).triggerTs.length;
        if (got !== sequence.expectCount) {
          unstable.push({ id: sequence.id, expected: sequence.expectCount, got: [got] });
        }
      }
    }

    console.log(
      `[intent-jitter] ${INTENT_SEQUENCES.length * variants} 个变体，结论不一致 ${unstable.length} 个：${JSON.stringify(
        unstable.slice(0, 10),
      )}`,
    );
    // 抖动只影响「同一组合里信号是否还落在 5s 窗口内」，允许极少数边界变体翻转
    expect(unstable.length / (INTENT_SEQUENCES.length * variants)).toBeLessThanOrEqual(0.05);
  });
});
