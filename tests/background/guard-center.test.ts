/**
 * 小窗居中与屏幕提示校验的单测（纯函数，不碰 chrome API）。
 * 「屏幕正中」这条是用户明确提的，窗口尺寸与位置算错会直接表现成「弹在角落里」。
 */
import { describe, expect, it } from 'vitest';
import { centerOnScreen, readScreenHint } from '../../src/background/guard';

describe('屏幕居中', () => {
  it('1080p 工作区：520×400 落在正中', () => {
    expect(centerOnScreen({ left: 0, top: 0, width: 1920, height: 1040 }, 520, 400)).toEqual({
      left: 700,
      top: 320,
    });
  });

  it('副屏为负坐标时按该屏计算', () => {
    expect(centerOnScreen({ left: -1920, top: 0, width: 1920, height: 1040 }, 520, 400)).toEqual({
      left: -1220,
      top: 320,
    });
  });

  it('屏幕比窗口还窄时贴左，不跑出可用区域', () => {
    expect(centerOnScreen({ left: 0, top: 0, width: 400, height: 300 }, 520, 400)).toEqual({
      left: 0,
      top: 0,
    });
  });
});

describe('屏幕提示校验', () => {
  it('四个数字齐全才认', () => {
    expect(readScreenHint({ left: 0, top: 0, width: 1920, height: 1040 })).toEqual({
      left: 0,
      top: 0,
      width: 1920,
      height: 1040,
    });
  });

  it('缺字段 / 非数字 / 非对象一律不认', () => {
    expect(readScreenHint({ left: 0, top: 0, width: 1920 })).toBeNull();
    expect(readScreenHint({ left: 0, top: 0, width: '1920', height: 1040 })).toBeNull();
    expect(readScreenHint(null)).toBeNull();
    expect(readScreenHint(42)).toBeNull();
  });

  it('宽高非正或大得离谱不认', () => {
    expect(readScreenHint({ left: 0, top: 0, width: 0, height: 1040 })).toBeNull();
    expect(readScreenHint({ left: 0, top: 0, width: 1920, height: -1 })).toBeNull();
    expect(readScreenHint({ left: 0, top: 0, width: 99999, height: 1040 })).toBeNull();
  });
});
