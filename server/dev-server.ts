/**
 * 本地 HTTPS 演练代理（3-8 / 3-11 的演练入口；不是部署产物）。
 *
 * 四种模式，全部只在本机跑：
 * - fake：不联网、不调模型，按请求里的段落数返回三条草稿。用于验证扩展能走通
 *   「https 端点 → background 转发 → 代理 provider → 气泡」整条路，并演练 3-11 的日志纪律。
 *   演示模式之外 MUST 在留档里注明这是本地假上游，不是实时能力（R06）。
 * - 503：直接回 503，演练降级。
 * - hang：不回包，演练超时（客户端 2.5s 后走模板）。
 * - real：交给 server/handler.ts（需要 LLM_API_KEY / LLM_MODEL）。
 *
 * 同时代理 `GET /neighbors`：与部署版共用 server/neighbors.ts，需要 ZHIHU_ACCESS_SECRET。
 * 这样「dashboard 选中星球 → /neighbors → 知乎搜索」整条真链路可以只在本机复现。
 *
 * 为什么能直接跑 .ts：Node 22.18+ 默认开启类型剥离，import 时显式写 .ts 即可。
 * 证书用自签（脚本与命令见 server/README.md），Chrome 侧演练时加 --ignore-certificate-errors。
 */
import { createServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { createHookHandler } from './handler.ts';
import { createNeighborsHandler } from './neighbors.ts';

const PORT = Number(process.env.PORT ?? 8443);
const MODE = process.env.PROXY_MODE ?? (process.env.LLM_API_KEY ? 'real' : 'fake');
const KEY_PATH = process.env.CERT_KEY ?? 'tmp/certs/dev-key.pem';
const CRT_PATH = process.env.CERT_CRT ?? 'tmp/certs/dev-cert.pem';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
  'access-control-max-age': '86400',
};

if (MODE === 'fake') console.warn('[drill] 本地假上游：返回预置草稿，不调用任何模型（演示模式）');
if (MODE !== 'real' && MODE !== 'fake' && MODE !== '503' && MODE !== 'hang') {
  console.error(`[drill] 未知 PROXY_MODE=${MODE}`);
  process.exit(1);
}

const realHandler = createHookHandler({
  env: process.env,
  log: (line) => console.log(JSON.stringify(line)),
});

const neighborsHandler = createNeighborsHandler({
  env: process.env,
  log: (line) => console.log(JSON.stringify({ drill: MODE, ...line })),
});

function fakeDrafts(body: string): unknown {
  let count = 3;
  try {
    const parsed = JSON.parse(body) as { payload?: { paragraphs?: unknown } };
    const paragraphs = parsed.payload?.paragraphs;
    if (Array.isArray(paragraphs) && paragraphs.length > 0) count = paragraphs.length;
  } catch {
    // 解析失败也返回草稿：演练关注链路，不关注入参
  }
  const strategies = ['suspense', 'counterintuitive', 'unfinished'] as const;
  const texts = ['还剩几成没看，后头有个转折。', '后面那说法跟直觉拧着，你先别急。', '作者留了个话头，就在下面几段。'];
  return strategies.map((strategy, index) => ({
    strategy,
    text: texts[index],
    paragraph: Math.min(count, index + 1),
  }));
}

function readBody(stream: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    stream.on('error', reject);
  });
}

const server = createServer(
  { key: readFileSync(KEY_PATH), cert: readFileSync(CRT_PATH) },
  (req, res) => {
    const startedAt = Date.now();
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    const method = req.method ?? 'GET';
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { ...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
      // 日志只记路径/状态/耗时，MUST NOT 记请求体或响应体（3-11）
      console.log(JSON.stringify({ drill: MODE, method, path, status, ms: Date.now() - startedAt }));
    };

    if (method === 'OPTIONS') {
      res.writeHead(204, CORS);
      res.end();
      return;
    }
    // /neighbors 是 GET；交给与部署版同一个 handler，避免本地演练和生产行为分叉
    if (path === '/neighbors') {
      if (method !== 'GET') {
        send(405, { ok: false, error: 'method-not-allowed' });
        return;
      }
      const request = new Request(`https://localhost:${PORT}${req.url ?? '/'}`, { method: 'GET' });
      void neighborsHandler(request).then(async (response) => {
        const text = await response.text();
        res.writeHead(response.status, { ...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(text);
      });
      return;
    }
    if (path !== '/hook') {
      send(404, { ok: false, error: 'not-found' });
      return;
    }
    if (method !== 'POST') {
      send(405, { ok: false, error: 'method-not-allowed' });
      return;
    }

    void readBody(req).then((body) => {
      // 3-11 证据：只记键名，不记任何值（演练时显式开启）
      if (process.env.DRILL_LOG_KEYS === '1') {
        let topKeys: string[] = [];
        let payloadKeys: string[] = [];
        try {
          const parsed = JSON.parse(body) as { payload?: Record<string, unknown> };
          topKeys = Object.keys(parsed);
          payloadKeys = parsed.payload ? Object.keys(parsed.payload) : [];
        } catch {
          topKeys = ['<unparsable>'];
        }
        console.log(JSON.stringify({ drill: MODE, request: { topKeys, payloadKeys } }));
      }
      if (MODE === '503') {
        send(503, { ok: false, error: 'drill-503' });
        return;
      }
      if (MODE === 'hang') {
        // 永不回包：等客户端 2.5s 超时后走模板降级
        console.log(JSON.stringify({ drill: MODE, method, path, status: 0, ms: Date.now() - startedAt }));
        return;
      }
      if (MODE === 'fake') {
        send(200, { ok: true, data: fakeDrafts(body), model: 'drill-fake-v1', promptVersion: 'drill-p0', tokens: 0 });
        return;
      }
      // real：把 Node 请求转成 Web 标准 Request 再交给生产 handler
      const url = `https://localhost:${PORT}${path}`;
      const request = new Request(url, { method, headers: { 'content-type': 'application/json' }, body });
      void realHandler(request).then(async (response) => {
        const text = await response.text();
        res.writeHead(response.status, { ...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(text);
      });
    });
  },
);

server.listen(PORT, () => {
  console.log(`[drill] https://localhost:${PORT}/hook（PROXY_MODE=${MODE}）`);
});
