// 碰撞分区与动作表（plan §6 T2-6）。只测纯函数：DOM 与动画留真实页面实测。
import { describe, expect, it } from 'vitest';
import {
  ACTIONS,
  ACTION_BY_ZONE,
  classifyZone,
  isPetAction,
  PET_ACTIONS,
} from '../../src/content/pet/actions';

const SIZE = 128;

describe('classifyZone', () => {
  it('顶部中间算头', () => {
    expect(classifyZone(64, 20, SIZE, SIZE)).toBe('head');
    expect(classifyZone(0, 0, SIZE, SIZE)).toBe('head');
  });

  it('底部算脚', () => {
    expect(classifyZone(64, 120, SIZE, SIZE)).toBe('feet');
    expect(classifyZone(5, SIZE - 1, SIZE, SIZE)).toBe('feet');
  });

  it('中段两侧算手', () => {
    expect(classifyZone(10, 70, SIZE, SIZE)).toBe('hand');
    expect(classifyZone(SIZE - 10, 70, SIZE, SIZE)).toBe('hand');
  });

  it('中段中央算身体', () => {
    expect(classifyZone(64, 70, SIZE, SIZE)).toBe('body');
  });

  it('头部优先于手：靠近上方的边角仍算头', () => {
    expect(classifyZone(4, 20, SIZE, SIZE)).toBe('head');
  });

  it('宽高为 0 时不除零，退化成 head', () => {
    expect(classifyZone(0, 0, 0, 0)).toBe('head');
  });

  it('边界值：0.42 归身体，0.78 归脚', () => {
    expect(classifyZone(64, SIZE * 0.42, SIZE, SIZE)).toBe('body');
    expect(classifyZone(64, SIZE * 0.78, SIZE, SIZE)).toBe('feet');
  });
});

describe('动作表', () => {
  it('四个区各有动作，不共用', () => {
    const actions = Object.values(ACTION_BY_ZONE);
    expect(actions).toHaveLength(4);
    expect(new Set(actions).size).toBe(4);
  });

  it('每个动作都有中文名、GIF、时长与台词', () => {
    for (const action of PET_ACTIONS) {
      const spec = ACTIONS[action];
      expect(spec.label.length).toBeGreaterThan(0);
      expect(spec.gif.endsWith('.gif')).toBe(true);
      expect(spec.durationMs).toBeGreaterThanOrEqual(1500);
      expect(spec.line.length).toBeGreaterThan(0);
    }
  });

  it('isPetAction 只放行白名单', () => {
    expect(isPetAction('bounce')).toBe(true);
    expect(isPetAction('greet')).toBe(false);
    expect(isPetAction(undefined)).toBe(false);
    expect(isPetAction(3)).toBe(false);
  });
});
