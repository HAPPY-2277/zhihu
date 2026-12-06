/**
 * Netlify Functions v2 入口（备用部署形态）。
 *
 * 原因：Cloudflare `*.workers.dev` 在国内 DNS 被污染，评委打不开；Netlify 的
 * `*.netlify.app` 可正常解析。Worker 本体是 Web 标准 Request → Response，
 * 这里只做一层搬运，不复制业务逻辑，也不含任何密钥。
 */
import worker, { type WorkerEnv } from '../../server/worker.ts';

export default async function handler(request: Request): Promise<Response> {
  return worker.fetch(request, process.env as unknown as WorkerEnv);
}

export const config = { path: '/*' };
