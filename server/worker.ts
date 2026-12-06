/**
 * Cloudflare Workers / Netlify Functions 共用入口（T3-2 的两种部署形态）。
 *
 * 只做路由分发：所有密钥与模型 id 来自环境变量，本文件与仓库内任何文件都不含凭据。
 * 根路径返回作品落地页（黑客松提交的「可运行体验链接」），`/api/oauth/*` 与 `/auth/callback`
 * 交给 OAuth handler，`/neighbors` 与 `/hook` 保持原样。
 *
 * 部署 MUST 先获批准（AGENTS §9 A2），本仓库只提交代码，部署地址见 server/README.md。
 */
import { createHookHandler } from './handler.ts';
import { createNeighborsHandler } from './neighbors.ts';
import { createOAuthHandler } from './oauth.ts';
import { renderLandingPage } from './landing.ts';

export interface WorkerEnv {
  LLM_API_KEY?: string;
  LLM_BASE_URL?: string;
  LLM_MODEL?: string;
  LLM_TIMEOUT_MS?: string;
  ALLOWED_ORIGIN?: string;
  /** 知乎开放平台 access secret：搜索/邻居与 OAuth 用户接口共用，只放部署平台 Secret */
  ZHIHU_ACCESS_SECRET?: string;
  ZHIHU_API_BASE?: string;
  /** 用户接口的域名根（不是邻居接口那个完整搜索地址），默认 https://developer.zhihu.com */
  ZHIHU_USER_API_BASE?: string;
  /** 知乎 OAuth：app_id 与回调地址可公开；app_key 与会话密钥 MUST NOT 进仓库 */
  ZHIHU_OAUTH_APP_ID?: string;
  ZHIHU_OAUTH_APP_KEY?: string;
  ZHIHU_OAUTH_REDIRECT_URI?: string;
  OAUTH_SESSION_SECRET?: string;
  /** 落地页下载按钮指向的公开安装包地址 */
  RELEASE_URL?: string;
}

const OAUTH_ROUTES = new Set([
  '/api/oauth/status',
  '/api/oauth/start',
  '/api/oauth/run-all',
  '/api/oauth/logout',
  '/auth/callback',
]);

export default {
  fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const path = new URL(request.url).pathname.replace(/\/+$/, '') || '/';
    const runtimeEnv = env as Record<string, string | undefined>;

    if (path === '/' || path === '/index.html') {
      if (request.method !== 'GET') {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: false, error: 'method-not-allowed' }), {
            status: 405,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          }),
        );
      }
      return Promise.resolve(
        new Response(renderLandingPage(runtimeEnv), {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
        }),
      );
    }

    if (OAUTH_ROUTES.has(path)) {
      return createOAuthHandler({ env: runtimeEnv })(request);
    }

    if (path === '/neighbors') {
      return createNeighborsHandler({ env: runtimeEnv })(request);
    }
    return createHookHandler({ env: runtimeEnv })(request);
  },
};
