/**
 * 最小代理转发（plan §2.3 第 2/3/5 步、T3-2 的客户端侧）。
 *
 * background 只做无状态转发（E11）：不缓存、不落盘、不改写响应。
 * 日志纪律（§0.7）：只记 requestId / 耗时 / 状态码 / token 数，MUST NOT 记请求体或响应体正文——
 * 这里是「正文不出扩展、更不进日志」的最后一道，写错一行就等于把隐私承诺作废。
 *
 * 密钥不在这里：代理地址由 settings.proxyEndpoint 提供，调用凭证只在服务端环境变量里（§9）。
 */
import type { HookRequestAction, HookRequestResponse } from '../shared/messages';
import type { OutboundPayload } from '../shared/types';
import { OUTBOUND_KEYS } from '../shared/outbound';

/** 分步链路单次转发上限。整条链预算 2.5s（E09），这里不能比它更宽 */
export const PROXY_TIMEOUT_MS = 2500;
/** 单次生成（直答）上限：直答实测 2–3s，仍要留出降级余量 */
export const PROXY_TIMEOUT_MS_ONESHOT = 5000;

/** 只允许 https：代理是公网服务，明文 http 会把正文暴露在链路上 */
export function isAllowedEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && url.hostname.length > 0;
  } catch {
    return false;
  }
}

export function hookEndpointOf(endpoint: string): string {
  return `${endpoint.replace(/\/+$/, '')}/hook`;
}

export interface ProxyLogLine {
  requestId: string;
  action: HookRequestAction;
  ms: number;
  status: number;
  /** 响应里的用量信息，只有计数没有内容；拿不到就缺省 */
  tokens?: number;
}

/**
 * 把 HTTP 状态收窄成失败类型（T5-1）。
 * 429 是标准的限流码；知乎开放平台的额度不足实测走 403，两者都按「额度」报，
 * 这样 UI 能说清楚「不是网断了」；其余 4xx/5xx 仍归 http。
 */
export function reasonOfStatus(status: number): 'quota' | 'http' {
  return status === 429 || status === 403 ? 'quota' : 'http';
}

export interface ForwardHookOptions {
  endpoint: string;
  action: HookRequestAction;
  payload: OutboundPayload;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (line: ProxyLogLine) => void;
}

/**
 * 转发一次。返回结构化结果而不是抛错：调用方（content 侧流水线）要能按失败类型决定降级层级，
 * 而不是拿到一个不知道是超时还是 401 的异常。
 */
export async function forwardHook(options: ForwardHookOptions): Promise<HookRequestResponse> {
  if (!isAllowedEndpoint(options.endpoint)) return { ok: false, reason: 'bad-endpoint' };

  const now = options.now ?? (() => Date.now());
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const defaultTimeout =
    options.action === 'oneshot' ? PROXY_TIMEOUT_MS_ONESHOT : PROXY_TIMEOUT_MS;
  const timeoutMs = options.timeoutMs ?? defaultTimeout;
  const requestId = `${now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const startedAt = now();

  // 请求体只放白名单四字段：这里显式按键重建，防止 payload 上被挂了别的属性
  const body = JSON.stringify({
    action: options.action,
    payload: {
      contentId: options.payload.contentId,
      title: options.payload.title,
      sessionId: options.payload.sessionId,
      paragraphs: options.payload.paragraphs,
    },
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const report = (status: number, tokens?: number): void => {
    const line: ProxyLogLine = { requestId, action: options.action, ms: now() - startedAt, status };
    if (tokens !== undefined) line.tokens = tokens;
    options.log?.(line);
  };

  try {
    const response = await doFetch(hookEndpointOf(options.endpoint), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      signal: controller.signal,
    });

    if (!response.ok) {
      report(response.status);
      return { ok: false, reason: reasonOfStatus(response.status) };
    }

    const data: unknown = await response.json();
    const tokens = typeof data === 'object' && data !== null ? (data as { tokens?: unknown }).tokens : undefined;
    report(response.status, typeof tokens === 'number' ? tokens : undefined);
    return { ok: true, data };
  } catch {
    // abort 与网络错误要分开：前者可以再试短超时，后者说明网络本身不通
    const timedOut = controller.signal.aborted;
    report(0);
    return { ok: false, reason: timedOut ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

/** 自检用：确认即将发出的请求体只有四个键（3-11 的断言口径） */
export function outboundBodyKeys(): readonly string[] {
  return OUTBOUND_KEYS;
}
