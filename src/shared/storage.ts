/**
 * chrome.storage.local 的最小封装（E10：分 key 存储、写失败必须当失败处理）。
 *
 * 为什么单独抽这一层：缓存与限流都要落盘，而 content 与单测环境拿到的 storage 不一样
 * （Node 单测没有 chrome）。把「区域接口 + 失败语义」固定在这里，上层只依赖 LocalArea，
 * 单测可以注入假实现，不必 mock 整个 chrome 对象。
 */

/** 只声明用到的三个方法；chrome.storage.StorageArea 结构兼容 */
export interface LocalArea {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

/** 取扩展的 storage.local；不在扩展环境（单测、离线脚本）返回 null */
export function chromeLocalArea(): LocalArea | null {
  const area = (globalThis as { chrome?: { storage?: { local?: LocalArea } } }).chrome?.storage?.local;
  return area ?? null;
}

let warnedWrite = false;

/**
 * 写一个 key。返回 false 表示失败（quota / storage 不可用）：
 * E10 要求「超限 MUST 按写入失败处理，MUST NOT 假设静默丢弃」，调用方据此决定是否降级。
 */
export async function writeValue(area: LocalArea | null, key: string, value: unknown): Promise<boolean> {
  if (!area) return false;
  try {
    await area.set({ [key]: value });
    return true;
  } catch (error) {
    if (!warnedWrite) {
      warnedWrite = true;
      console.warn('[zhpet] 写入 storage 失败（可能超出 quota），本页改用内存态', error);
    }
    return false;
  }
}

/** 读一个 key；读失败按「不存在」处理，不让存储故障拖死注入 */
export async function readValue(area: LocalArea | null, key: string): Promise<unknown> {
  if (!area) return undefined;
  try {
    const stored = await area.get(key);
    return stored[key];
  } catch {
    return undefined;
  }
}

/** 列出全部 key（缓存水合与过期清理用）；失败返回空表 */
export async function readAll(area: LocalArea | null): Promise<Record<string, unknown>> {
  if (!area) return {};
  try {
    return await area.get(null);
  } catch {
    return {};
  }
}

/** 删除若干 key；失败不抛，过期清理属于尽力而为 */
export async function removeKeys(area: LocalArea | null, keys: readonly string[]): Promise<void> {
  if (!area || keys.length === 0) return;
  try {
    await area.remove([...keys]);
  } catch {
    // 清不掉就留着，下次水合再判过期
  }
}
