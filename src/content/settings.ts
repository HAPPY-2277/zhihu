// settings 读写（E10：一个逻辑集合一个 key；写失败必须当失败处理，不假设静默丢弃）
import type { Settings } from '../shared/types';

export const DEFAULT_SETTINGS: Settings = {
  demoMode: false,
  petEnabled: true,
  noticeAcked: false,
  leaveGuard: true,
  schemaVersion: '0.1',
  // 交付版默认代理：Netlify Functions（*.netlify.app 国内可解析）。
  // Cloudflare Workers 的 *.workers.dev 在国内 DNS 被污染，不作为默认。
  proxyEndpoint: 'https://zhpet-hook-proxy.netlify.app',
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 匿名会话 id（契约 §3.2：首次安装生成一次，MUST NOT 绑定知乎账号）。
 * 存储不可用时退回内存值：宁可这一次换 id，也不能让出站载荷缺字段。
 */
export async function readSessionId(): Promise<string> {
  try {
    const stored = await chrome.storage.local.get('sessionId');
    const existing = stored.sessionId;
    if (typeof existing === 'string' && UUID_RE.test(existing)) return existing;
    const created = crypto.randomUUID();
    await chrome.storage.local.set({ sessionId: created });
    return created;
  } catch {
    return crypto.randomUUID();
  }
}
