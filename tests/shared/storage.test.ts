import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LocalArea } from '../../src/shared/storage';

function areaOf(overrides: Partial<LocalArea> = {}): LocalArea {
  return {
    get: vi.fn(async () => ({})),
    set: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    ...overrides,
  };
}

/** storage.ts 有模块级的「只警告一次」标志，需要时清掉模块缓存重载 */
async function freshStorage() {
  vi.resetModules();
  return import('../../src/shared/storage');
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('chromeLocalArea', () => {
  it('扩展环境返回 storage.local，Node 环境返回 null', async () => {
    const { chromeLocalArea } = await freshStorage();
    expect(chromeLocalArea()).toBeNull();
    const area = areaOf();
    vi.stubGlobal('chrome', { storage: { local: area } });
    expect(chromeLocalArea()).toBe(area);
    vi.unstubAllGlobals();
    vi.stubGlobal('chrome', {});
    expect(chromeLocalArea()).toBeNull();
  });
});

describe('writeValue / readValue', () => {
  it('写入成功返回 true；storage 不可用返回 false 且不抛', async () => {
    const { writeValue } = await freshStorage();
    const area = areaOf();
    await expect(writeValue(area, 'settings', { petEnabled: true })).resolves.toBe(true);
    expect(area.set).toHaveBeenCalledWith({ settings: { petEnabled: true } });
    await expect(writeValue(null, 'settings', {})).resolves.toBe(false);
  });

  it('写失败按失败处理，且只警告一次（E10：超限不当静默丢弃）', async () => {
    const { writeValue } = await freshStorage();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failing = areaOf({
      set: vi.fn(async () => {
        throw new Error('QUOTA_BYTES quota exceeded');
      }),
    });
    await expect(writeValue(failing, 'a', 1)).resolves.toBe(false);
    await expect(writeValue(failing, 'b', 2)).resolves.toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('读存在的 key 返回值，读失败或缺 key 返回 undefined', async () => {
    const { readValue } = await freshStorage();
    const area = areaOf({ get: vi.fn(async () => ({ settings: { petEnabled: false } })) });
    await expect(readValue(area, 'settings')).resolves.toEqual({ petEnabled: false });
    await expect(readValue(area, 'missing')).resolves.toBeUndefined();
    const broken = areaOf({
      get: vi.fn(async () => {
        throw new Error('storage unavailable');
      }),
    });
    await expect(readValue(broken, 'settings')).resolves.toBeUndefined();
    await expect(readValue(null, 'settings')).resolves.toBeUndefined();
  });
});

describe('readAll / removeKeys', () => {
  it('列出全部 key，失败返回空表', async () => {
    const { readAll } = await freshStorage();
    const area = areaOf({ get: vi.fn(async () => ({ a: 1, b: 2 })) });
    await expect(readAll(area)).resolves.toEqual({ a: 1, b: 2 });
    const broken = areaOf({
      get: vi.fn(async () => {
        throw new Error('bad');
      }),
    });
    await expect(readAll(broken)).resolves.toEqual({});
    await expect(readAll(null)).resolves.toEqual({});
  });

  it('批量删除走一次 remove；空列表与失败都不抛', async () => {
    const { removeKeys } = await freshStorage();
    const area = areaOf();
    await removeKeys(area, ['hookCache:a', 'hookCache:b']);
    expect(area.remove).toHaveBeenCalledWith(['hookCache:a', 'hookCache:b']);
    await removeKeys(area, []);
    expect(area.remove).toHaveBeenCalledTimes(1);
    const broken = areaOf({
      remove: vi.fn(async () => {
        throw new Error('bad');
      }),
    });
    await expect(removeKeys(broken, ['x'])).resolves.toBeUndefined();
    await expect(removeKeys(null, ['x'])).resolves.toBeUndefined();
  });
});
