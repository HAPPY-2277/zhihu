/**
 * 生态联动服务端（T4-6）：`GET /neighbors?q=<标题>&count=5`。
 *
 * 为什么放在代理里：知乎搜索接口要 access secret，密钥 MUST NOT 进扩展包（§9）。
 * 这里只透出公开展示字段，不返回原文、不落库；日志只有状态码、条数与耗时，Query 不进日志。
 * 部署尚未获批（A2），未部署时 dashboard 走降级提示，不假装有邻居。
 */

export const NEIGHBOR_QUERY_MAX = 120;
export const NEIGHBOR_COUNT_MAX = 8;
export const NEIGHBOR_TIMEOUT_MS = 4000;

export interface NeighborDeps {
  env: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (line: { status: number; count: number; ms: number; error?: string }) => void;
}

export interface NeighborOut {
  title: string;
  url: string;
  excerpt: string;
  votes: number;
  comments: number;
  author: string;
}

const DEFAULT_API_BASE = 'https://developer.zhihu.com/api/v1/content/zhihu_search';

function jsonResponse(status: number, body: unknown, origin: string): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': origin,
      'cache-control': 'no-store',
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** 只收知乎站内 https 链接；接口返回的 Url 带 UTM，原样给出方便溯源 */
function isZhihuUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && (url.hostname === 'www.zhihu.com' || url.hostname === 'zhuanlan.zhihu.com');
  } catch {
    return false;
  }
}

export function mapSearchItems(payload: unknown, limit: number): NeighborOut[] {
  if (!isRecord(payload)) return [];
  const data = isRecord(payload.Data) ? payload.Data : null;
  const items = data && Array.isArray(data.Items) ? data.Items : [];
  const out: NeighborOut[] = [];
  for (const item of items) {
    if (!isRecord(item)) continue;
    const title = str(item.Title);
    const url = str(item.Url);
    if (!title || !isZhihuUrl(url)) continue;
    out.push({
      title,
      url,
      excerpt: str(item.ContentText).slice(0, 120),
      votes: num(item.VoteUpCount),
      comments: num(item.CommentCount),
      author: str(item.AuthorName).slice(0, 40),
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function createNeighborsHandler(deps: NeighborDeps): (request: Request) => Promise<Response> {
  const now = deps.now ?? (() => Date.now());
  const doFetch = deps.fetchImpl ?? globalThis.fetch;
  const log = deps.log ?? ((line) => console.log(JSON.stringify(line)));
  const origin = deps.env.ALLOWED_ORIGIN?.trim() || '*';
  const secret = deps.env.ZHIHU_ACCESS_SECRET?.trim() ?? '';
  const apiBase = deps.env.ZHIHU_API_BASE?.trim() || DEFAULT_API_BASE;

  return async function handle(request: Request): Promise<Response> {
    const startedAt = now();
    const report = (status: number, count: number, error?: string): void => {
      log({ status, count, ms: now() - startedAt, ...(error ? { error } : {}) });
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': origin,
          'access-control-allow-methods': 'GET, OPTIONS',
          'access-control-allow-headers': 'content-type',
          'access-control-max-age': '86400',
        },
      });
    }

    if (request.method !== 'GET') {
      report(405, 0);
      return jsonResponse(405, { ok: false, error: 'method-not-allowed' }, origin);
    }

    const url = new URL(request.url);
    const query = (url.searchParams.get('q') ?? '').trim();
    const rawCount = Number(url.searchParams.get('count') ?? '5');
    const count = Number.isFinite(rawCount) ? Math.min(NEIGHBOR_COUNT_MAX, Math.max(1, Math.round(rawCount))) : 5;
    if (!query || query.length > NEIGHBOR_QUERY_MAX) {
      report(400, 0, 'bad-query');
      return jsonResponse(400, { ok: false, error: 'bad-query' }, origin);
    }
    if (!secret) {
      // 缺密钥是部署侧问题，不是客户端错误；不把「没配置」说成「没结果」
      report(500, 0, 'config');
      return jsonResponse(500, { ok: false, error: 'server-config' }, origin);
    }

    const upstream = new URL(apiBase);
    upstream.searchParams.set('Query', query);
    upstream.searchParams.set('Count', String(count));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), NEIGHBOR_TIMEOUT_MS);
    try {
      const response = await doFetch(upstream.toString(), {
        method: 'GET',
        headers: {
          authorization: `Bearer ${secret}`,
          'x-request-timestamp': String(Math.floor(now() / 1000)),
          'content-type': 'application/json',
        },
        signal: controller.signal,
      });
      if (!response.ok) {
        report(502, 0, `http-${response.status}`);
        return jsonResponse(502, { ok: false, error: 'upstream' }, origin);
      }
      const payload: unknown = await response.json();
      const code = isRecord(payload) ? num(payload.Code) : -1;
      if (code !== 0) {
        report(502, 0, `code-${code}`);
        return jsonResponse(502, { ok: false, error: 'upstream' }, origin);
      }
      const items = mapSearchItems(payload, count);
      report(200, items.length);
      if (items.length === 0) return jsonResponse(200, { ok: true, data: { items: [] } }, origin);
      return jsonResponse(200, { ok: true, data: { items } }, origin);
    } catch {
      const timedOut = controller.signal.aborted;
      report(timedOut ? 504 : 502, 0, timedOut ? 'timeout' : 'network');
      return jsonResponse(timedOut ? 504 : 502, { ok: false, error: timedOut ? 'timeout' : 'upstream' }, origin);
    } finally {
      clearTimeout(timer);
    }
  };
}
