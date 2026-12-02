/**
 * 代理的单一端点 `/hook`（plan T3-2）。
 *
 * 本体是 Web 标准的 Request → Response，够 Cloudflare Workers 直接用，也能被本地
 * HTTPS 演练脚本（server/dev-server.ts）原样包一层，不必维护两份逻辑。
 *
 * 日志纪律（§0.7）：每行只记 requestId / action / 耗时 / 状态码 / token 数 / 模型 id。
 * MUST NOT 记请求体、响应体或任何段落文本——这一行写错，隐私承诺就作废。
 * 本文件 MUST NOT console.log 正文；错误信息也只带状态码与类别。
 */
import type { HookStrategy } from '../src/shared/types.ts';
import { OUTBOUND_KEYS, outboundKeysOf, pickOutbound } from '../src/shared/outbound.ts';
import { buildMessages, PROMPT_VERSION, RESULT_KEY, type ChatMessage, type HookAction } from './prompts.ts';
import { callLlm, LlmError, llmConfigFromEnv } from './llm.ts';

export type { HookAction };

const ACTIONS: readonly HookAction[] = ['tension', 'generate', 'rewrite', 'oneshot'];
const STRATEGIES: readonly HookStrategy[] = ['suspense', 'counterintuitive', 'unfinished'];
const MAX_DRAFTS = 3;
const MAX_TENSION_ITEMS = 5;
const MAX_TENSION_CHARS = 120;

/** 生成草稿。服务端不补 contentId/锚点：那两个字段由客户端用本地窗口确定性填上 */
export interface HookDraft {
  strategy: HookStrategy;
  text: string;
  /** 指向窗口里的第几段，1 起；客户端据此生成逐字锚点 */
  paragraph: number;
}

export interface TensionPayload {
  turns: string[];
  conclusions: string[];
  counterintuitive: string[];
  evidence: string[];
  controversies: string[];
}

export interface ServerLogLine {
  requestId: string;
  action: HookAction | '-';
  ms: number;
  status: number;
  tokens?: number;
  model?: string;
  error?: string;
  /** 上游 HTTP 状态码（仅错误时带，便于区分 429 与 5xx）；不落响应体 */
  upstreamStatus?: number;
}

export interface HookHandlerDeps {
  env: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (line: ServerLogLine) => void;
}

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

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 模型输出可能包了别的键或直接是数组，这里只接受契约里的顶层键 */
function extractResult(action: HookAction, parsed: unknown): unknown {
  if (!isRecord(parsed)) return undefined;
  const value = parsed[RESULT_KEY[action]];
  return value !== undefined ? value : undefined;
}

function sanitizeTension(value: unknown): TensionPayload | null {
  if (!isRecord(value)) return null;
  const take = (input: unknown): string[] =>
    Array.isArray(input)
      ? input
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter((item) => item.length > 0 && item.length <= MAX_TENSION_CHARS)
          .slice(0, MAX_TENSION_ITEMS)
      : [];
  return {
    turns: take(value.turns),
    conclusions: take(value.conclusions),
    counterintuitive: take(value.counterintuitive),
    evidence: take(value.evidence),
    controversies: take(value.controversies),
  };
}

/** 逐条校验草稿：策略在枚举内、段落号落在窗口里、文本非空且不超长 */
export function sanitizeDrafts(value: unknown, windowCount: number): HookDraft[] {
  if (!Array.isArray(value)) return [];
  const drafts: HookDraft[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const strategy = item.strategy;
    const text = typeof item.text === 'string' ? item.text.trim() : '';
    const paragraph = item.paragraph;
    if (typeof strategy !== 'string' || !STRATEGIES.includes(strategy as HookStrategy)) continue;
    if (text.length === 0 || Array.from(text).length > 80) continue;
    if (
      typeof paragraph !== 'number' ||
      !Number.isInteger(paragraph) ||
      paragraph < 1 ||
      paragraph > windowCount
    ) {
      continue;
    }
    drafts.push({ strategy: strategy as HookStrategy, text, paragraph });
    if (drafts.length >= MAX_DRAFTS) break;
  }
  return drafts;
}

function sanitizeRewrites(value: unknown): Array<{ text: string }> {
  if (!Array.isArray(value)) return [];
  const out: Array<{ text: string }> = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.text !== 'string') continue;
    const text = item.text.trim();
    if (text.length === 0 || Array.from(text).length > 42) continue;
    out.push({ text });
    if (out.length >= MAX_DRAFTS) break;
  }
  return out;
}

function parseBody(raw: string): { action: HookAction; payload: NonNullable<ReturnType<typeof pickOutbound>> } | null {
  const parsed = parseJson(raw);
  if (!isRecord(parsed)) return null;
  // 顶层只允许 action + payload：多出的键一律拒绝，避免夹带
  for (const key of Object.keys(parsed)) if (key !== 'action' && key !== 'payload') return null;
  const action = parsed.action;
  if (typeof action !== 'string' || !ACTIONS.includes(action as HookAction)) return null;
  const payload = pickOutbound(parsed.payload);
  if (!payload) return null;
  // pickOutbound 会重建对象；这里再核一次键集合，防的是将来有人改成展开赋值（3-11）
  if (outboundKeysOf(payload).join(',') !== [...OUTBOUND_KEYS].sort().join(',')) return null;
  return { action: action as HookAction, payload };
}

/** 解析模型回复；解析失败返回 undefined，由调用方按 502 处理 */
function parseModelOutput(action: HookAction, content: string): unknown {
  const parsed = parseJson(content);
  return extractResult(action, parsed);
}

export function createHookHandler(deps: HookHandlerDeps): (request: Request) => Promise<Response> {
  const now = deps.now ?? (() => Date.now());
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const log = deps.log ?? ((line: ServerLogLine) => console.log(JSON.stringify(line)));
  const origin = deps.env.ALLOWED_ORIGIN?.trim() || '*';

  return async function handle(request: Request): Promise<Response> {
    const startedAt = now();
    const requestId = crypto.randomUUID();
    let action: HookAction | '-' = '-';

    const report = (status: number, extra: Partial<ServerLogLine> = {}): void => {
      log({ requestId, action, ms: now() - startedAt, status, ...extra });
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': origin,
          'access-control-allow-methods': 'POST, OPTIONS',
          'access-control-allow-headers': 'content-type',
          'access-control-max-age': '86400',
        },
      });
    }

    const path = new URL(request.url).pathname.replace(/\/+$/, '') || '/';
    if (path !== '/hook') {
      report(404);
      return jsonResponse(404, { ok: false, error: 'not-found' }, origin);
    }
    if (request.method !== 'POST') {
      report(405);
      return jsonResponse(405, { ok: false, error: 'method-not-allowed' }, origin);
    }

    let body: { action: HookAction; payload: NonNullable<ReturnType<typeof pickOutbound>> } | null = null;
    try {
      body = parseBody(await request.text());
    } catch {
      body = null;
    }
    if (!body) {
      report(400);
      return jsonResponse(400, { ok: false, error: 'bad-request' }, origin);
    }
    action = body.action;

    let config;
    try {
      config = llmConfigFromEnv(deps.env, fetchImpl);
    } catch (error) {
      // 缺密钥是部署侧配置问题，不是客户端错误；日志只记类别
      const kind = error instanceof LlmError ? error.kind : 'config';
      report(500, { error: kind });
      return jsonResponse(500, { ok: false, error: 'server-config' }, origin);
    }

    const messages: ChatMessage[] = buildMessages(body.action, body.payload);
    try {
      // 单次生成要给直答留出 2–3s 的实际耗时（实测 1.9–2.6s），其余动作仍按 2s 预算
      const timeoutMs = body.action === 'oneshot' ? 3600 : undefined;
      const result = await callLlm(config, messages, timeoutMs);
      if (body.action === 'oneshot') {
        const parsed = parseJson(result.content);
        if (!isRecord(parsed)) {
          report(502, { error: 'bad-json' });
          return jsonResponse(502, { ok: false, error: 'bad-json' }, origin);
        }
        const drafts = sanitizeDrafts(parsed.hooks, body.payload.paragraphs.length);
        if (drafts.length === 0) {
          report(502, { error: 'empty-output' });
          return jsonResponse(502, { ok: false, error: 'empty-output' }, origin);
        }
        report(200, {
          ...(result.tokens !== undefined ? { tokens: result.tokens } : {}),
          model: config.model,
        });
        return jsonResponse(
          200,
          {
            ok: true,
            data: { hooks: drafts },
            model: config.model,
            promptVersion: PROMPT_VERSION,
            ...(result.tokens !== undefined ? { tokens: result.tokens } : {}),
          },
          origin,
        );
      }
      const data = parseModelOutput(body.action, result.content);
      if (data === undefined) {
        report(502, { error: 'bad-json' });
        return jsonResponse(502, { ok: false, error: 'bad-json' }, origin);
      }
      const shaped =
        body.action === 'tension'
          ? sanitizeTension(data)
          : body.action === 'generate'
            ? sanitizeDrafts(data, body.payload.paragraphs.length)
            : sanitizeRewrites(data);
      if (shaped === null || (Array.isArray(shaped) && shaped.length === 0)) {
        report(502, { error: 'empty-output' });
        return jsonResponse(502, { ok: false, error: 'empty-output' }, origin);
      }
      report(200, {
        ...(result.tokens !== undefined ? { tokens: result.tokens } : {}),
        model: config.model,
      });
      return jsonResponse(
        200,
        { ok: true, data: shaped, model: config.model, promptVersion: PROMPT_VERSION, ...(result.tokens !== undefined ? { tokens: result.tokens } : {}) },
        origin,
      );
    } catch (error) {
      const kind = error instanceof LlmError ? error.kind : 'upstream';
      const status = kind === 'timeout' ? 504 : 502;
      // 只带上游状态码，便于排查 429 / 5xx；响应体可能回显请求内容，不落日志
      const upstreamStatus = error instanceof LlmError ? error.status : undefined;
      report(status, upstreamStatus !== undefined ? { error: kind, upstreamStatus } : { error: kind });
      return jsonResponse(status, { ok: false, error: kind }, origin);
    }
  };
}
