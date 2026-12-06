import { describe, expect, it } from 'vitest';
import {
  createOAuthHandler,
  isPublicCallback,
  openSession,
  readRuntime,
  runUserInterfaces,
  sealSession,
  USER_INTERFACES,
  type OAuthRuntime,
} from '../../server/oauth.ts';

const BASE_ENV = {
  ZHIHU_OAUTH_APP_ID: '1651',
  ZHIHU_OAUTH_APP_KEY: 'test-app-key',
  ZHIHU_ACCESS_SECRET: 'test-access-secret',
  ZHIHU_OAUTH_REDIRECT_URI: 'https://demo.example.com/auth/callback',
  OAUTH_SESSION_SECRET: 'test-session-secret',
  ZHIHU_USER_API_BASE: 'https://api.example.com',
};

function runtimeOf(env: Record<string, string | undefined>): OAuthRuntime {
  const { runtime } = readRuntime(env);
  if (!runtime) throw new Error('runtime expected');
  return runtime;
}

function cookieOf(response: Response, name: string): string | null {
  const raw = response.headers.get('set-cookie');
  if (!raw) return null;
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${name}=`)) return trimmed.slice(name.length + 1).split(';')[0] ?? null;
  }
  return null;
}

describe('readRuntime', () => {
  it('缺凭证时列出缺的键，不臆造默认值', () => {
    const { runtime, missing } = readRuntime({});
    expect(runtime).toBeNull();
    expect(missing).toContain('ZHIHU_OAUTH_APP_ID');
    expect(missing).toContain('ZHIHU_OAUTH_APP_KEY');
    expect(missing).toContain('ZHIHU_ACCESS_SECRET');
    expect(missing).toContain('ZHIHU_OAUTH_REDIRECT_URI');
    expect(missing).toContain('OAUTH_SESSION_SECRET');
  });

  it('回调是本地地址时拒绝启动', () => {
    const { runtime, missing } = readRuntime({ ...BASE_ENV, ZHIHU_OAUTH_REDIRECT_URI: 'https://127.0.0.1/auth/callback' });
    expect(runtime).toBeNull();
    expect(missing.join()).toContain('公网');
  });

  it('凭证齐全时给出运行时', () => {
    const runtime = runtimeOf(BASE_ENV);
    expect(runtime.appId).toBe('1651');
    expect(runtime.apiBase).toBe('https://api.example.com');
  });
});

describe('isPublicCallback', () => {
  it('只认公网 https 且以 /auth/callback 结尾', () => {
    expect(isPublicCallback('https://demo.example.com/auth/callback')).toBe(true);
    expect(isPublicCallback('http://demo.example.com/auth/callback')).toBe(false);
    expect(isPublicCallback('https://localhost/auth/callback')).toBe(false);
    expect(isPublicCallback('https://192.168.1.4/auth/callback')).toBe(false);
    expect(isPublicCallback('https://172.20.0.1/auth/callback')).toBe(false);
    expect(isPublicCallback('https://demo.example.com/cb')).toBe(false);
    expect(isPublicCallback('not-a-url')).toBe(false);
  });
});

describe('会话加解密', () => {
  it('往返一致，错密钥解不开', async () => {
    const payload = { token: 'tok', expiresAt: 1700000000000, profile: { name: '看山', avatarUrl: null, headline: null }, stateVerified: false };
    const sealed = await sealSession(payload, 'k1');
    const opened = await openSession(sealed, 'k1');
    expect(opened?.token).toBe('tok');
    expect(opened?.profile?.name).toBe('看山');
    expect(await openSession(sealed, 'k2')).toBeNull();
    expect(await openSession('garbage', 'k1')).toBeNull();
  });
});

describe('status', () => {
  it('未配置时如实说明，不报错', async () => {
    const handler = createOAuthHandler({ env: {}, log: () => {} });
    const body = (await (await handler(new Request('https://demo.example.com/api/oauth/status'))).json()) as Record<string, unknown>;
    expect(body.configured).toBe(false);
    expect(body.authorized).toBe(false);
    expect(body.missing).toEqual(expect.arrayContaining(['ZHIHU_OAUTH_APP_KEY']));
  });

  it('已配置但未登录时 authorized=false', async () => {
    const handler = createOAuthHandler({ env: BASE_ENV, log: () => {} });
    const body = (await (await handler(new Request('https://demo.example.com/api/oauth/status'))).json()) as Record<string, unknown>;
    expect(body.configured).toBe(true);
    expect(body.authorized).toBe(false);
    expect(body.appId).toBe('1651');
  });

  it('会话过期后不再算已登录', async () => {
    const sealed = await sealSession(
      { token: 't', expiresAt: 1000, profile: null, stateVerified: false },
      BASE_ENV.OAUTH_SESSION_SECRET,
    );
    const handler = createOAuthHandler({ env: BASE_ENV, now: () => 999_999, log: () => {} });
    const request = new Request('https://demo.example.com/api/oauth/status', {
      headers: { cookie: `zhpet_oauth=${sealed}` },
    });
    const body = (await (await handler(request)).json()) as Record<string, unknown>;
    expect(body.authorized).toBe(false);
  });
});

describe('start', () => {
  it('302 到知乎授权页并下发 state cookie', async () => {
    const handler = createOAuthHandler({ env: BASE_ENV, log: () => {} });
    const response = await handler(new Request('https://demo.example.com/api/oauth/start'));
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('location') ?? '');
    expect(location.origin).toBe('https://openapi.zhihu.com');
    expect(location.pathname).toBe('/authorize');
    expect(location.searchParams.get('app_id')).toBe('1651');
    expect(location.searchParams.get('redirect_uri')).toBe('https://demo.example.com/auth/callback');
    expect(location.searchParams.get('response_type')).toBe('code');
    expect(location.searchParams.get('state')).toBeTruthy();
    expect(response.headers.get('set-cookie')).toContain('HttpOnly');
  });

  it('缺凭证时 503，不把用户送去一个注定失败的授权页', async () => {
    const handler = createOAuthHandler({ env: {}, log: () => {} });
    const response = await handler(new Request('https://demo.example.com/api/oauth/start'));
    expect(response.status).toBe(503);
  });
});

describe('callback', () => {
  const tokenBody = { access_token: 'oauth-token', token_type: 'Bearer', expires_in: 3600 };
  const profileBody = { data: { name: '刘看山', avatar_url: 'https://pic1.zhimg.com/a.jpg', headline: '看山' } };

  function fetchStub(calls: string[]): typeof fetch {
    return (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (url.includes('/access_token')) {
        return new Response(JSON.stringify(tokenBody), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('openapi.zhihu.com/user')) {
        return new Response(JSON.stringify(profileBody), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
  }

  it('缺授权码时回到错误页且不清空会话 cookie 之外的任何东西', async () => {
    const handler = createOAuthHandler({ env: BASE_ENV, log: () => {} });
    const response = await handler(new Request('https://demo.example.com/auth/callback?state=abc'));
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toContain('oauth=error');
    expect(response.headers.get('location')).toContain('reason=code-missing');
  });

  it('state 不匹配时拒绝', async () => {
    const handler = createOAuthHandler({ env: BASE_ENV, log: () => {} });
    const request = new Request('https://demo.example.com/auth/callback?authorization_code=c&state=other', {
      headers: { cookie: 'zhpet_state=abc' },
    });
    const response = await handler(request);
    expect(response.headers.get('location')).toContain('reason=state-mismatch');
  });

  it('换到 token 后写入加密会话，并标记 state 未校验', async () => {
    const calls: string[] = [];
    const handler = createOAuthHandler({ env: BASE_ENV, fetchImpl: fetchStub(calls), log: () => {} });
    const response = await handler(new Request('https://demo.example.com/auth/callback?authorization_code=the-code'));
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toContain('oauth=success');
    expect(response.headers.get('location')).toContain('state=unverified');
    const sealed = cookieOf(response, 'zhpet_oauth');
    expect(sealed).toBeTruthy();
    const session = await openSession(sealed ?? '', BASE_ENV.OAUTH_SESSION_SECRET);
    expect(session?.token).toBe('oauth-token');
    expect(session?.profile?.name).toBe('刘看山');
    expect(session?.stateVerified).toBe(false);
    expect(calls.some((u) => u.includes('/access_token'))).toBe(true);
  });

  it('token 接口失败时不落会话', async () => {
    const failing = (async () => new Response('{"error":"bad"}', { status: 500 })) as typeof fetch;
    const handler = createOAuthHandler({ env: BASE_ENV, fetchImpl: failing, log: () => {} });
    const response = await handler(new Request('https://demo.example.com/auth/callback?authorization_code=c'));
    expect(response.headers.get('location')).toContain('oauth=error');
    expect(cookieOf(response, 'zhpet_oauth')).toBeNull();
  });
});

describe('run-all', () => {
  function sessionCookie(token: string, expiresAt = 9_999_999_999_999): Promise<string> {
    return sealSession({ token, expiresAt, profile: null, stateVerified: false }, BASE_ENV.OAUTH_SESSION_SECRET);
  }

  it('未登录时 401', async () => {
    const handler = createOAuthHandler({ env: BASE_ENV, log: () => {} });
    const response = await handler(new Request('https://demo.example.com/api/oauth/run-all', { method: 'POST' }));
    expect(response.status).toBe(401);
  });

  it('非 POST 时 405', async () => {
    const handler = createOAuthHandler({ env: BASE_ENV, log: () => {} });
    const response = await handler(new Request('https://demo.example.com/api/oauth/run-all'));
    expect(response.status).toBe(405);
  });

  it('五项接口各取一条，没有收藏夹算空数据', async () => {
    const runtime = runtimeOf(BASE_ENV);
    const doFetch = (async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const endpoint = url.pathname;
      if (endpoint.endsWith('/favlists')) {
        return new Response(JSON.stringify({ Code: 0, Data: { Items: [] } }));
      }
      if (endpoint.endsWith('/collections')) {
        return new Response(JSON.stringify({ Code: 500, Message: '额度不足' }));
      }
      return new Response(JSON.stringify({ Code: 0, Data: { Items: [{ Title: `title-${endpoint}` }] } }));
    }) as typeof fetch;

    const results = await runUserInterfaces(runtime, 'tok', doFetch, () => 1_700_000_000_000);
    expect(results).toHaveLength(USER_INTERFACES.length);
    expect(results[0]?.status).toBe('success');
    expect(results[2]?.status).toBe('empty');
    expect(results[3]?.status).toBe('empty');
    expect(results[3]?.message).toContain('收藏夹');
    expect(results[4]?.status).toBe('error');
    expect(results[4]?.message).toContain('额度不足');
  });

  it('收藏夹有 UrlToken 时继续取收藏内容', async () => {
    const runtime = runtimeOf(BASE_ENV);
    const seen: string[] = [];
    const doFetch = (async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      seen.push(url.pathname + url.search);
      if (url.pathname.endsWith('/favlists')) {
        return new Response(JSON.stringify({ Code: 0, Data: { Items: [{ UrlToken: '77' }] } }));
      }
      return new Response(JSON.stringify({ Code: 0, Data: { Items: [{ Title: 't' }] } }));
    }) as typeof fetch;

    const results = await runUserInterfaces(runtime, 'tok', doFetch, () => 1_700_000_000_000);
    expect(results[3]?.status).toBe('success');
    expect(seen.some((u) => u.includes('FavlistUrlToken=77'))).toBe(true);
  });
});

describe('logout', () => {
  it('清掉会话 cookie', async () => {
    const handler = createOAuthHandler({ env: BASE_ENV, log: () => {} });
    const response = await handler(new Request('https://demo.example.com/api/oauth/logout', { method: 'POST' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
  });
});
