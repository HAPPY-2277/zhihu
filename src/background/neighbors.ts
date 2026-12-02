/**
 * 生态联动转发（T4-6）：dashboard → background → `${endpoint}/neighbors`。
 *
 * 为什么不从 dashboard 直接 fetch：扩展页与服务 worker 一样受 CORS 约束，统一走 background
 * 可以复用 endpoint 白名单与超时口径，也避免把代理地址散落到两个页面里。
 * 日志只记状态码与条数：Query 是帖子标题，同样不进日志（§0.7）。
 */
import type { NeighborItem, NeighborResponse } from '../shared/messages';
import { isAllowedEndpoint, reasonOfStatus } from './proxy';

export const NEIGHBOR_TIMEOUT_MS = 4000;
export const NEIGHBOR_DEFAULT_COUNT = 5;
export const NEIGHBOR_MAX_COUNT = 8;

export function neighborEndpointOf(endpoint: string): string {
  return `${endpoint.replace(/\/+$/, '')}/neighbors`;
}

export interface ForwardNeighborsOptions {
  endpoint: string;
  query: string;
  count?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (line: { ms: number; status: number; count: number }) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** 只收 https 的知乎站内链接：邻居区是跳转入口，不能变成任意 URL 展示位 */
function isZhihuUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && (url.hostname === 'www.zhihu.com' || url.hostname === 'zhuanlan.zhihu.com');
  } catch {
    return false;
  }
}

function parseItem(raw: unknown): NeighborItem | null {
  if (!isRecord(raw)) return null;
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (!title || !isZhihuUrl(url)) return null;
  return {
    title,
    url,
    excerpt: typeof raw.excerpt === 'string' ? raw.excerpt.trim().slice(0, 120) : '',
    votes: typeof raw.votes === 'number' && Number.isFinite(raw.votes) ? raw.votes : 0,
    comments: typeof raw.comments === 'number' && Number.isFinite(raw.comments) ? raw.comments : 0,
    author: typeof raw.author === 'string' ? raw.author.trim().slice(0, 40) : '',
  };
}

export function sanitizeNeighborItems(value: unknown): NeighborItem[] {
  if (!Array.isArray(value)) return [];
  const items: NeighborItem[] = [];
  for (const raw of value) {
    const item = parseItem(raw);
    if (item) items.push(item);
    if (items.length >= NEIGHBOR_MAX_COUNT) break;
  }
  return items;
}

export async function forwardNeighbors(options: ForwardNeighborsOptions): Promise<NeighborResponse> {
  if (!isAllowedEndpoint(options.endpoint)) return { ok: false, reason: 'bad-endpoint' };
  const query = options.query.trim();
  if (!query) return { ok: false, reason: 'bad-endpoint' };

  const now = options.now ?? (() => Date.now());
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? NEIGHBOR_TIMEOUT_MS;
  const count = Math.min(NEIGHBOR_MAX_COUNT, Math.max(1, options.count ?? NEIGHBOR_DEFAULT_COUNT));
  const startedAt = now();

  const url = new URL(neighborEndpointOf(options.endpoint));
  url.searchParams.set('q', query.slice(0, 120));
  url.searchParams.set('count', String(count));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await doFetch(url.toString(), {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    const items = response.ok ? sanitizeNeighborItems(await readItems(response)) : [];
    options.log?.({ ms: now() - startedAt, status: response.status, count: items.length });
    if (!response.ok) return { ok: false, reason: reasonOfStatus(response.status) };
    if (items.length === 0) return { ok: false, reason: 'empty' };
    return { ok: true, items };
  } catch {
    options.log?.({ ms: now() - startedAt, status: 0, count: 0 });
    return { ok: false, reason: controller.signal.aborted ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

async function readItems(response: Response): Promise<unknown> {
  try {
    const body: unknown = await response.json();
    if (!isRecord(body)) return [];
    // 服务端信封 { ok, data: { items } }；只认这一种，避免把上游原始结构直接透出去
    if (body.ok !== true || !isRecord(body.data)) return [];
    return body.data.items;
  } catch {
    return [];
  }
}
