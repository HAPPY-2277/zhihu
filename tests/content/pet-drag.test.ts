// 拖拽位置夹取（T2-5 / 2-4）。只测纯函数，DOM 部分留真实页面实测。
import { describe, expect, it } from 'vitest';
import { clampPosition, DEFAULT_POSITION, PET_SIZE } from '../../src/content/pet/drag';

const VIEWPORT = { width: 1440, height: 900 };

describe('clampPosition', () => {
  it('默认位不变（右下角落在视口内）', () => {
    expect(clampPosition(DEFAULT_POSITION, VIEWPORT)).toEqual(DEFAULT_POSITION);
  });

  it('拖出左上角时被夹到 8px 边距', () => {
    expect(clampPosition({ right: -50, bottom: -20 }, VIEWPORT)).toEqual({ right: 8, bottom: 8 });
  });

  it('拖出右下角时被夹到视口内（留 8px 边距）', () => {
    expect(clampPosition({ right: 9999, bottom: 9999 }, VIEWPORT)).toEqual({
      right: VIEWPORT.width - PET_SIZE - 8,
      bottom: VIEWPORT.height - PET_SIZE - 8,
    });
  });

  it('小数位取整，避免 storage 里出现浮点抖动', () => {
    expect(clampPosition({ right: 120.4, bottom: 88.6 }, VIEWPORT)).toEqual({ right: 120, bottom: 89 });
  });

  it('视口小于桌宠尺寸时不产生负值', () => {
    expect(clampPosition({ right: 30, bottom: 30 }, { width: 100, height: 100 })).toEqual({
      right: 8,
      bottom: 8,
    });
  });
});
