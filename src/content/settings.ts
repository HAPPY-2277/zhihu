// settings 读写（E10：一个逻辑集合一个 key；写失败必须当失败处理，不假设静默丢弃）
import type { Settings } from '../shared/types';

export const DEFAULT_SETTINGS: Settings = {
  demoMode: false,
  petEnabled: true,
  noticeAcked: false,
  schemaVersion: '0.1',
};

export async function readSettings(): Promise<Settings> {
  try {
    const stored = await chrome.storage.local.get('settings');
    const raw = stored.settings as Partial<Settings> | undefined;
    return { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
  } catch (error) {
    // 存储不可用不能拖死注入，按默认值继续但要留痕
    console.warn('[zhpet] 读取设置失败，按默认值继续', error);
    return { ...DEFAULT_SETTINGS };
  }
}

export async function patchSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await readSettings()), ...patch };
  try {
    await chrome.storage.local.set({ settings: next });
  } catch (error) {
    console.warn('[zhpet] 写入设置失败（可能超出 quota）', error);
  }
  return next;
}
