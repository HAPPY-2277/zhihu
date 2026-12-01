/**
 * Cloudflare Workers 入口（T3-2 的部署形态之一，plan §0.4「Cloudflare Workers / Deno Deploy 二选一」）。
 *
 * 只做一件事：把 Workers 的 fetch 事件交给 createHookHandler。密钥与模型 id 全部来自
 * Worker 环境变量（wrangler secret / Dashboard），本文件与仓库内任何文件都不含凭据。
 *
 * 部署 MUST 先获批准（AGENTS §9 A2），本仓库当前只提交代码、不提交部署地址。
 */
import { createHookHandler } from './handler.ts';
import { createNeighborsHandler } from './neighbors.ts';

export interface WorkerEnv {
  LLM_API_KEY?: string;
  LLM_BASE_URL?: string;
  LLM_MODEL?: string;
  LLM_TIMEOUT_MS?: string;
  ALLOWED_ORIGIN?: string;
  /** 知乎搜索开放接口的 access secret，只在本 Worker 环境变量里（MUST NOT 进仓库） */
  ZHIHU_ACCESS_SECRET?: string;
  ZHIHU_API_BASE?: string;
}

export default {
  fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const path = new URL(request.url).pathname.replace(/\/+$/, '') || '/';
    if (path === '/neighbors') {
      return createNeighborsHandler({ env: env as Record<string, string | undefined> })(request);
    }
    return createHookHandler({ env: env as Record<string, string | undefined> })(request);
  },
};
