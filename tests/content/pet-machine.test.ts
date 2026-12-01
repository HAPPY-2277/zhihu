import { describe, expect, it } from 'vitest';
import {
  GREET_DURATION_MS,
  INITIAL,
  MIN_DWELL_MS,
  SLEEPY_AFTER_MS,
  WANDER_AFTER_MS,
  transition,
  tickEvent,
  type PetSnapshot,
} from '../../src/content/pet/machine';

const at = (state: PetSnapshot['state'], since: number): PetSnapshot => ({ state, since });

describe('machine 六态迁移', () => {
  it('enter 进入 greet', () => {
    const next = transition(INITIAL, { type: 'enter', now: 1000 });
    expect(next).toEqual({ state: 'greet', since: 1000 });
  });

  it('greet 未满 5s 不转 idle', () => {
    const next = transition(at('greet', 1000), { type: 'tick', now: 4000, stalledMs: 0, anomaly: null, generating: false });
    expect(next.state).toBe('greet');
  });

  it('greet 满 5s 转 idle（2-2）', () => {
    const next = transition(at('greet', 1000), {
      type: 'tick',
      now: 1000 + GREET_DURATION_MS,
      stalledMs: 0,
      anomaly: null,
      generating: false,
    });
    expect(next.state).toBe('idle');
    expect(next.since).toBe(1000 + GREET_DURATION_MS);
  });

  it('最短驻留内不二次迁移（E06 1.5s）', () => {
    const next = transition(at('greet', 1000), {
      type: 'tick',
      now: 1000 + MIN_DWELL_MS - 1,
      stalledMs: SLEEPY_AFTER_MS,
      anomaly: null,
      generating: false,
    });
    expect(next.state).toBe('greet');
  });

  it('停滞 8s 进 wander', () => {
    const next = transition(at('idle', 0), {
      type: 'tick',
      now: WANDER_AFTER_MS,
      stalledMs: WANDER_AFTER_MS,
      anomaly: null,
      generating: false,
    });
    expect(next.state).toBe('wander');
  });

  it('停滞 40s 进 sleepy（2-3）', () => {
    const next = transition(at('wander', 20000), {
      type: 'tick',
      now: 60000,
      stalledMs: SLEEPY_AFTER_MS,
      anomaly: null,
      generating: false,
    });
    expect(next.state).toBe('sleepy');
  });

  it('恢复阅读 2s 内从 sleepy 回 idle', () => {
    const next = transition(at('sleepy', 60000), {
      type: 'tick',
      now: 61500,
      stalledMs: 0,
      anomaly: null,
      generating: false,
    });
    expect(next.state).toBe('idle');
  });

  it('速率异常直接进 sleepy', () => {
    const next = transition(at('idle', 0), {
      type: 'tick',
      now: 2000,
      stalledMs: 0,
      anomaly: 'revisit',
      generating: false,
    });
    expect(next.state).toBe('sleepy');
  });

  // 实测踩到的坑：reader 的 slow 只统计「整段滚出视口」的字数，滚动几屏但段落没整段离开时
  // slow 会一直挂着，若拿它触发 sleepy，恢复滚动也永远睡不醒（2-3 首轮实测）
  it('slow 不触发 sleepy，交给停滞计时', () => {
    const next = transition(at('idle', 0), {
      type: 'tick',
      now: 20000,
      stalledMs: 0,
      anomaly: 'slow',
      generating: false,
    });
    expect(next.state).toBe('idle');
  });

  it('slow 挂着时恢复滚动仍能回 idle', () => {
    const next = transition(at('sleepy', 60000), {
      type: 'tick',
      now: 62000,
      stalledMs: 0,
      anomaly: 'slow',
      generating: false,
    });
    expect(next.state).toBe('idle');
  });

  it('fast 进入 sleepy 后需等停速才回 idle', () => {
    const next = transition(at('sleepy', 60000), {
      type: 'tick',
      now: 62000,
      stalledMs: 0,
      anomaly: 'fast',
      generating: false,
    });
    expect(next.state).toBe('sleepy');
  });

  it('生成中进 working，结束后回 idle', () => {
    const working = transition(at('idle', 0), {
      type: 'tick',
      now: 5000,
      stalledMs: 0,
      anomaly: null,
      generating: true,
    });
    expect(working.state).toBe('working');
    const done = transition(working, {
      type: 'tick',
      now: 7000,
      stalledMs: 0,
      anomaly: null,
      generating: false,
    });
    expect(done.state).toBe('idle');
  });

  it('hook 三连：start → shown → close', () => {
    const working = transition(at('idle', 0), { type: 'hook-start', now: 5000 });
    expect(working.state).toBe('working');
    const hook = transition(working, { type: 'hook-shown', now: 6600 });
    expect(hook.state).toBe('hook');
    const closed = transition(hook, { type: 'hook-close', now: 8100 });
    expect(closed.state).toBe('idle');
  });

  it('hook 态不被 tick 抢走', () => {
    const hook = at('hook', 6600);
    const next = transition(hook, {
      type: 'tick',
      now: 90000,
      stalledMs: 80000,
      anomaly: 'fast',
      generating: false,
    });
    expect(next).toBe(hook);
  });

  it('greet-done 事件直接收尾', () => {
    const next = transition(at('greet', 1000), { type: 'greet-done', now: 6000 });
    expect(next.state).toBe('idle');
  });

  it('同态事件不产生新对象（便于上层跳过重渲染）', () => {
    const idle = at('idle', 0);
    const next = transition(idle, { type: 'tick', now: 1000, stalledMs: 0, anomaly: null, generating: false });
    expect(next).toBe(idle);
  });

  it('tickEvent 把快照折算成事件', () => {
    expect(tickEvent(1000, { anomaly: 'slow' }, 123)).toEqual({
      type: 'tick',
      now: 1000,
      stalledMs: 123,
      anomaly: 'slow',
      generating: false,
    });
  });
});
