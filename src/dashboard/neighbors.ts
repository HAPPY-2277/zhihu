import { MSG_NEIGHBOR_REQUEST, type NeighborItem } from '../shared/messages';

/**
 * 知识图谱邻居（T4-6）。
 *
 * 成功：至少 1 条真实结果（验收要 ≥3 条，由请求 count=5 保证上限内取够）。
 * 失败：返回结构化 reason，由 UI 显示降级提示；MUST NOT 用假数据填充（R05/R06）。
 */
export type NeighborResult = { ok: true; items: NeighborItem[] } | { ok: false; reason: NeighborFailReason };

export type NeighborFailReason =
  | 'unconfigured'
  | 'bad-endpoint'
  | 'timeout'
  | 'http'
  | 'network'
  | 'empty'
  | 'quota';

export const NEIGHBOR_FAIL_TEXT: Record<NeighborFailReason, string> = {
  unconfigured: '还没配置代理地址，邻居区先空着。这不是没有相关内容，是通道没开。',
  'bad-endpoint': '代理地址不合法，邻居查询没发出去。',
  timeout: '搜索超时了，知乎那边没及时回话。',
  http: '搜索接口返回异常，稍后再试。',
  network: '网络不通，邻居区暂时连不上。',
  empty: '这篇标题没搜到相关的知乎内容。',
  quota: '知乎搜索的额度用完了（今天先到这儿），明天恢复；这一块不影响上面已经画出来的足迹。',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isItem(value: unknown): value is NeighborItem {
  if (!isRecord(value)) return false;
  return (
    typeof value.title === 'string' &&
    typeof value.url === 'string' &&
    typeof value.excerpt === 'string' &&
    typeof value.votes === 'number' &&
    typeof value.comments === 'number' &&
    typeof value.author === 'string'
  );
}

export function parseNeighborResponse(value: unknown): NeighborResult {
  if (!isRecord(value)) return { ok: false, reason: 'network' };
  if (value.ok === true && Array.isArray(value.items)) {
    const items = value.items.filter(isItem);
    return items.length > 0 ? { ok: true, items } : { ok: false, reason: 'empty' };
  }
  const reason = typeof value.reason === 'string' ? value.reason : '';
  const known: NeighborFailReason[] = ['bad-endpoint', 'timeout', 'http', 'network', 'empty', 'quota'];
  return { ok: false, reason: known.includes(reason as NeighborFailReason) ? (reason as NeighborFailReason) : 'network' };
}

export interface FetchNeighborsOptions {
  title: string;
  endpoint: string | null;
  count?: number;
}

export async function fetchNeighbors(options: FetchNeighborsOptions): Promise<NeighborResult> {
  const endpoint = options.endpoint?.trim();
  if (!endpoint) return { ok: false, reason: 'unconfigured' };

  const count = Math.min(8, Math.max(3, options.count ?? 5));
  const runtime = (globalThis as { chrome?: { runtime?: { sendMessage?: (msg: unknown) => Promise<unknown> } } }).chrome?.runtime;
  try {
    if (runtime?.sendMessage) {
      const response: unknown = await runtime.sendMessage({
        type: MSG_NEIGHBOR_REQUEST,
        endpoint,
        query: options.title,
        count,
      });
      return parseNeighborResponse(response);
    }

    // 非扩展预览（vite dev）没有 background，只能直连；CORS 由服务端 ALLOWED_ORIGIN 放行
    const url = new URL(`${endpoint.replace(/\/+$/, '')}/neighbors`);
    url.searchParams.set('q', options.title);
    url.searchParams.set('count', String(count));
    const response = await fetch(url.toString(), { headers: { accept: 'application/json' } });
    if (!response.ok) return { ok: false, reason: 'http' };
    const body: unknown = await response.json();
    const items = isRecord(body) && isRecord(body.data) && Array.isArray(body.data.items)
      ? body.data.items.filter(isItem)
      : [];
    return items.length > 0 ? { ok: true, items } : { ok: false, reason: 'empty' };
  } catch {
    return { ok: false, reason: 'network' };
  }
}
