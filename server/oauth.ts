/**
 * 知乎 OAuth 落地页服务端（黑客松联调形态，非生产登录方案）。
 *
 * 为什么放在代理里：`app_key` 与开放平台 Access Secret 都 MUST NOT 进扩展包（AGENTS §9），
 * 浏览器侧只拿到「授权成功/失败」与公开展示字段。token 不落库、不写日志，只放在
 * AES-GCM 加密的 HttpOnly cookie 里，3600 秒后自然过期。
 *
 * 已知协议缺口（见 .workbuddy/skills/zhihu-hackathon/references/oauth-boundary.md）：
 * 回调实测不返 state、无 PKCE / scope / refresh / revoke，因此页面必须标注「仅适合临时联调」。
 */

export const OAUTH_SESSION_COOKIE = 'zhpet_oauth';
export const OAUTH_STATE_COOKIE = 'zhpet_state';
export const OAUTH_SESSION_MAX_AGE = 3600;

const AUTHORIZE_URL = 'https://openapi.zhihu.com/authorize';
const TOKEN_URL = 'https://openapi.zhihu.com/access_token';
const PROFILE_URL = 'https://openapi.zhihu.com/user';
const DEFAULT_API_BASE = 'https://developer.zhihu.com';
const UPSTREAM_TIMEOUT_MS = 8000;

export interface UserInterface {
  id: string;
  name: string;
  endpoint: string;
}

/** 五项用户接口；收藏内容依赖第一条收藏夹的 UrlToken，顺序不能换 */
export const USER_INTERFACES: readonly UserInterface[] = [
  { id: 'contents', name: '我的创作', endpoint: '/api/v1/user/contents' },
  { id: 'followees', name: '我的关注', endpoint: '/api/v1/user/followees' },
  { id: 'favlists', name: '收藏夹', endpoint: '/api/v1/user/favlists' },
  { id: 'favlist_contents', name: '收藏内容', endpoint: '/api/v1/user/favlist_contents' },
  { id: 'collections', name: '近期收藏', endpoint: '/api/v1/user/collections' },
];

export type InterfaceStatus = 'success' | 'empty' | 'error';

export interface InterfaceResult {
  id: string;
  name: string;
  status: InterfaceStatus;
  item: Record<string, unknown> | null;
  message: string | null;
}

export interface OAuthProfile {
  name: string | null;
  avatarUrl: string | null;
  headline: string | null;
}

export interface SessionPayload {
  token: string;
  expiresAt: number;
  profile: OAuthProfile | null;
  stateVerified: boolean;
}

export interface OAuthDeps {
  env: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (line: { status: number; route: string; ms: number; error?: string }) => void;
}

export interface OAuthRuntime {
  appId: string;
  appKey: string;
  accessSecret: string;
  redirectUri: string;
  apiBase: string;
  sessionSecret: string;
}

/** 缺任何一个凭证都不发请求，避免把「没配置」说成「授权失败」 */
export function readRuntime(env: Record<string, string | undefined>): {
  runtime: OAuthRuntime | null;
  missing: string[];
} {
  const appId = env.ZHIHU_OAUTH_APP_ID?.trim() ?? '';
  const appKey = env.ZHIHU_OAUTH_APP_KEY?.trim() ?? '';
  const accessSecret = env.ZHIHU_ACCESS_SECRET?.trim() ?? '';
  const redirectUri = env.ZHIHU_OAUTH_REDIRECT_URI?.trim() ?? '';
  const sessionSecret = env.OAUTH_SESSION_SECRET?.trim() ?? '';
  // 注意：不能复用 ZHIHU_API_BASE —— 那是邻居接口的完整搜索地址，这里要的是用户接口的域名根
  const apiBase = env.ZHIHU_USER_API_BASE?.trim() || DEFAULT_API_BASE;
  const missing: string[] = [];
  if (!appId) missing.push('ZHIHU_OAUTH_APP_ID');
  if (!appKey) missing.push('ZHIHU_OAUTH_APP_KEY');
  if (!accessSecret) missing.push('ZHIHU_ACCESS_SECRET');
  if (!redirectUri) missing.push('ZHIHU_OAUTH_REDIRECT_URI');
  if (!sessionSecret) missing.push('OAUTH_SESSION_SECRET');
  if (missing.length > 0) return { runtime: null, missing };
  if (!isPublicCallback(redirectUri)) {
    // 本地地址换不到 token，宁可明确拒绝也不假装跑通
    return { runtime: null, missing: ['ZHIHU_OAUTH_REDIRECT_URI(必须是公网 https 且以 /auth/callback 结尾)'] };
  }
  return { runtime: { appId, appKey, accessSecret, redirectUri, apiBase, sessionSecret }, missing };
}

export function isPublicCallback(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || !url.pathname.endsWith('/auth/callback')) return false;
    const host = url.hostname.toLowerCase();
    return !(
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === '0.0.0.0' ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    );
  } catch {
    return false;
  }
}

function b64u(bytes: Uint8Array): string {
  let raw = '';
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64u(text: string): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

async function sessionKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/** WebCrypto 的 BufferSource 在 strict 类型下要求 ArrayBuffer，这里显式拷一份，避免隐式 SharedArrayBuffer 视图 */
function toBuffer(view: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(view.byteLength);
  new Uint8Array(copy).set(view);
  return copy;
}

export async function sealSession(payload: SessionPayload, secret: string): Promise<string> {
  const key = await sessionKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(payload));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: toBuffer(iv) }, key, toBuffer(plain)));
  const joined = new Uint8Array(iv.length + cipher.length);
  joined.set(iv, 0);
  joined.set(cipher, iv.length);
  return b64u(joined);
}

export async function openSession(value: string, secret: string): Promise<SessionPayload | null> {
  try {
    const joined = unb64u(value);
    if (joined.length <= 12) return null;
    const key = await sessionKey(secret);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toBuffer(joined.subarray(0, 12)) },
      key,
      toBuffer(joined.subarray(12)),
    );
    const parsed: unknown = JSON.parse(new TextDecoder().decode(plain));
    if (typeof parsed !== 'object' || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.token !== 'string' || typeof record.expiresAt !== 'number') return null;
    return {
      token: record.token,
      expiresAt: record.expiresAt,
      profile: (record.profile as OAuthProfile | null) ?? null,
      stateVerified: record.stateVerified === true,
    };
  } catch {
    return null;
  }
}

function readCookie(request: Request, name: string): string | null {
  const raw = request.headers.get('cookie');
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${name}=`)) return decodeURIComponent(trimmed.slice(name.length + 1));
  }
  return null;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function firstItem(payload: unknown): Record<string, unknown> | null {
  if (!isRecord(payload)) return null;
  const data = isRecord(payload.Data) ? payload.Data : null;
  const items = data && Array.isArray(data.Items) ? data.Items : [];
  const first = items[0];
  return isRecord(first) ? first : null;
}

function upstreamError(payload: unknown, fallback: string): string {
  if (!isRecord(payload)) return fallback;
  const data = payload.Data;
  const message = typeof data === 'string' ? data : isRecord(data) ? str(data.Message ?? data.message) : '';
  return (message || str(payload.Message) || str(payload.Error) || fallback).slice(0, 160);
}

async function callJson(
  doFetch: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<{ ok: true; payload: unknown } | { ok: false; error: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const response = await doFetch(url, { ...init, signal: controller.signal });
    if (!response.ok) return { ok: false, error: `http-${response.status}` };
    return { ok: true, payload: (await response.json()) as unknown };
  } catch {
    return { ok: false, error: controller.signal.aborted ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

function userHeaders(runtime: OAuthRuntime, token: string, now: () => number): Record<string, string> {
  return {
    authorization: `Bearer ${runtime.accessSecret}`,
    'x-oauth-token': token,
    'x-request-timestamp': String(Math.floor(now() / 1000)),
    'content-type': 'application/json',
  };
}

function queryFor(id: string, favlistToken: string | null): Record<string, string> {
  if (id === 'contents') return { Limit: '1', ContentType: 'all', Offset: '0', SortField: 'ts', SortOrder: 'desc' };
  if (id === 'followees') return { Limit: '1', Offset: '0' };
  if (id === 'favlist_contents' && favlistToken) return { Limit: '1', FavlistUrlToken: favlistToken, Offset: '0' };
  return { Limit: '1' };
}

/** 五项接口各取一条；没有收藏夹算空数据，不算失败 */
export async function runUserInterfaces(
  runtime: OAuthRuntime,
  token: string,
  doFetch: typeof fetch,
  now: () => number,
): Promise<InterfaceResult[]> {
  const results: InterfaceResult[] = [];
  let favlistToken: string | null = null;
  for (const definition of USER_INTERFACES) {
    if (definition.id === 'favlist_contents' && !favlistToken) {
      results.push({ ...definition, status: 'empty', item: null, message: '账号没有可用于测试的收藏夹。' });
      continue;
    }
    const url = new URL(`${runtime.apiBase.replace(/\/+$/, '')}${definition.endpoint}`);
    for (const [key, value] of Object.entries(queryFor(definition.id, favlistToken))) {
      url.searchParams.set(key, value);
    }
    const outcome = await callJson(doFetch, url.toString(), {
      method: 'GET',
      headers: userHeaders(runtime, token, now),
    });
    if (!outcome.ok) {
      results.push({ ...definition, status: 'error', item: null, message: outcome.error });
      continue;
    }
    const payload = outcome.payload;
    const code = isRecord(payload) && typeof payload.Code === 'number' ? payload.Code : 0;
    if (code !== 0) {
      results.push({ ...definition, status: 'error', item: null, message: upstreamError(payload, '接口失败') });
      continue;
    }
    const item = firstItem(payload);
    if (definition.id === 'favlists' && item) {
      const tokenValue = str(item.UrlToken);
      if (tokenValue) favlistToken = tokenValue;
    }
    results.push({
      ...definition,
      status: item ? 'success' : 'empty',
      item,
      message: item ? null : '接口成功但没有数据。',
    });
  }
  return results;
}

function htmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function createOAuthHandler(deps: OAuthDeps): (request: Request) => Promise<Response> {
  const now = deps.now ?? (() => Date.now());
  const doFetch = deps.fetchImpl ?? globalThis.fetch;
  const log = deps.log ?? ((line) => console.log(JSON.stringify(line)));

  return async function handle(request: Request): Promise<Response> {
    const startedAt = now();
    const url = new URL(request.url);
    const route = url.pathname.replace(/\/+$/, '') || '/';
    const report = (status: number, error?: string): void => {
      log({ status, route, ms: now() - startedAt, ...(error ? { error } : {}) });
    };
    const { runtime, missing } = readRuntime(deps.env);

    if (route === '/api/oauth/status') {
      if (!runtime) {
        report(200, 'unconfigured');
        return jsonResponse(200, {
          ok: true,
          configured: false,
          missing,
          authorized: false,
          appId: deps.env.ZHIHU_OAUTH_APP_ID?.trim() || null,
          redirectUri: deps.env.ZHIHU_OAUTH_REDIRECT_URI?.trim() || null,
          profile: null,
          stateVerified: null,
          expiresAt: null,
          interfaces: USER_INTERFACES,
        });
      }
      const session = await openSession(readCookie(request, OAUTH_SESSION_COOKIE) ?? '', runtime.sessionSecret);
      const alive = session !== null && session.expiresAt > now();
      report(200);
      return jsonResponse(200, {
        ok: true,
        configured: true,
        missing: [],
        authorized: alive,
        appId: runtime.appId,
        redirectUri: runtime.redirectUri,
        profile: alive ? session.profile : null,
        stateVerified: alive ? session.stateVerified : null,
        expiresAt: alive ? new Date(session.expiresAt).toISOString() : null,
        interfaces: USER_INTERFACES,
      });
    }

    if (route === '/api/oauth/start') {
      if (!runtime) {
        report(503, 'config');
        return jsonResponse(503, { ok: false, error: 'server-config', missing });
      }
      const state = b64u(crypto.getRandomValues(new Uint8Array(24)));
      const authorize = new URL(AUTHORIZE_URL);
      authorize.searchParams.set('redirect_uri', runtime.redirectUri);
      authorize.searchParams.set('app_id', runtime.appId);
      authorize.searchParams.set('response_type', 'code');
      authorize.searchParams.set('state', state);
      report(302);
      return new Response(null, {
        status: 302,
        headers: {
          location: authorize.toString(),
          'cache-control': 'no-store',
          'set-cookie': `${OAUTH_STATE_COOKIE}=${encodeURIComponent(state)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`,
        },
      });
    }

    if (route === '/auth/callback') {
      const fail = (code: string, message: string): Response => {
        report(302, code);
        const target = new URL('/', url);
        target.searchParams.set('oauth', 'error');
        target.searchParams.set('reason', code);
        return new Response(null, {
          status: 302,
          headers: {
            location: target.toString(),
            'cache-control': 'no-store',
            'set-cookie': `${OAUTH_STATE_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`,
          },
        });
      };
      if (!runtime) return fail('server-config', '服务端凭证未配置');
      // 实测回调用 authorization_code；token 接口表单字段仍是 code
      const code = url.searchParams.get('authorization_code') ?? url.searchParams.get('code') ?? '';
      if (!code) return fail('code-missing', '回调缺少授权码');
      const returnedState = url.searchParams.get('state');
      const expectedState = readCookie(request, OAUTH_STATE_COOKIE);
      let stateVerified = false;
      if (returnedState && expectedState) {
        if (returnedState !== expectedState) return fail('state-mismatch', 'state 校验失败');
        stateVerified = true;
      }

      const form = new URLSearchParams({
        app_id: runtime.appId,
        app_key: runtime.appKey,
        grant_type: 'authorization_code',
        redirect_uri: runtime.redirectUri,
        code,
      });
      const tokenOutcome = await callJson(doFetch, TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      });
      if (!tokenOutcome.ok) return fail('token-request', tokenOutcome.error);
      const tokenPayload = tokenOutcome.payload;
      const token = isRecord(tokenPayload) ? str(tokenPayload.access_token ?? (isRecord(tokenPayload.Data) ? tokenPayload.Data.access_token : '')) : '';
      if (!token) return fail('token-missing', upstreamError(tokenPayload, '未获得 access token'));
      const expiresIn = isRecord(tokenPayload) && Number(tokenPayload.expires_in) > 0 ? Number(tokenPayload.expires_in) : OAUTH_SESSION_MAX_AGE;
      const expiresAt = now() + Math.min(expiresIn, OAUTH_SESSION_MAX_AGE) * 1000;

      let profile: OAuthProfile | null = null;
      const profileOutcome = await callJson(doFetch, PROFILE_URL, {
        method: 'GET',
        headers: userHeaders(runtime, token, now),
      });
      if (profileOutcome.ok && isRecord(profileOutcome.payload)) {
        const source = isRecord(profileOutcome.payload.data)
          ? profileOutcome.payload.data
          : isRecord(profileOutcome.payload.Data)
            ? profileOutcome.payload.Data
            : null;
        if (source) {
          profile = {
            name: str(source.name ?? source.Fullname ?? source.fullname) || null,
            avatarUrl: str(source.avatar_url ?? source.AvatarUrl) || null,
            headline: str(source.headline ?? source.Headline) || null,
          };
        }
      }

      const sealed = await sealSession({ token, expiresAt, profile, stateVerified }, runtime.sessionSecret);
      report(302);
      const target = new URL('/', url);
      target.searchParams.set('oauth', 'success');
      if (!stateVerified) target.searchParams.set('state', 'unverified');
      return new Response(null, {
        status: 302,
        headers: {
          location: target.toString(),
          'cache-control': 'no-store',
          'set-cookie': [
            `${OAUTH_SESSION_COOKIE}=${encodeURIComponent(sealed)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${OAUTH_SESSION_MAX_AGE}`,
            `${OAUTH_STATE_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`,
          ].join(', '),
        },
      });
    }

    if (route === '/api/oauth/run-all') {
      if (request.method !== 'POST') {
        report(405);
        return jsonResponse(405, { ok: false, error: 'method-not-allowed' });
      }
      if (!runtime) {
        report(503, 'config');
        return jsonResponse(503, { ok: false, error: 'server-config', missing });
      }
      const session = await openSession(readCookie(request, OAUTH_SESSION_COOKIE) ?? '', runtime.sessionSecret);
      if (!session || session.expiresAt <= now()) {
        report(401, 'login-required');
        return jsonResponse(401, { ok: false, error: 'login-required' });
      }
      const results = await runUserInterfaces(runtime, session.token, doFetch, now);
      report(200);
      return jsonResponse(200, { ok: true, results });
    }

    if (route === '/api/oauth/logout') {
      if (request.method !== 'POST') {
        report(405);
        return jsonResponse(405, { ok: false, error: 'method-not-allowed' });
      }
      report(200);
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'set-cookie': `${OAUTH_SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`,
        },
      });
    }

    report(404, 'not-found');
    return jsonResponse(404, { ok: false, error: 'not-found' });
  };
}

export { htmlEscape };
