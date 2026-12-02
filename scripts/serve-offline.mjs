#!/usr/bin/env node
/**
 * 离线快照演练服务（T5-5）。
 *
 * 为什么需要它：内容脚本只在 `https://www.zhihu.com/question/*\/answer/*` 与
 * `https://zhuanlan.zhihu.com/p/*` 上注入，直接把本地 HTML 用 file:// 打开是演示不了的。
 * 这里用本地 HTTPS 服务 + Chrome 的 host 解析映射（见 samples/offline/README.md），
 * 让离线快照跑在「看起来就是知乎」的地址上，注入白名单一个字符都不用放宽。
 *
 * 断网可用：监听 127.0.0.1，不访问外网；证书自签，Chrome 侧用 --ignore-certificate-errors。
 *
 * 用法：
 *   node scripts/serve-offline.mjs            # 默认 8443
 *   node scripts/serve-offline.mjs --port 9443
 */
import { createServer } from 'node:https';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const samples = join(root, 'samples', 'offline');
const certDir = join(root, 'tmp', 'offline-certs');

const ROUTES = new Map([
  ['/question/400000001/answer/111111111', 'answer-111111111.html'],
  ['/p/700000001', 'column-700000001.html'],
  ['/p/700000002', 'column-700000002.html'],
]);

const PORT = Number(process.argv.includes('--port') ? process.argv[process.argv.indexOf('--port') + 1] : 8443);

function ensureCerts() {
  const cert = join(certDir, 'cert.pem');
  const key = join(certDir, 'key.pem');
  if (existsSync(cert) && existsSync(key)) return { cert, key };
  mkdirSync(certDir, { recursive: true });
  execFileSync(
    'openssl',
    [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '365',
      '-keyout', key,
      '-out', cert,
      '-subj', '/CN=www.zhihu.com',
      '-addext', 'subjectAltName=DNS:www.zhihu.com,DNS:zhuanlan.zhihu.com',
    ],
    { stdio: 'ignore' },
  );
  return { cert, key };
}

const { cert, key } = ensureCerts();

const server = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (req, res) => {
  const url = new URL(req.url ?? '/', `https://${req.headers.host ?? 'www.zhihu.com'}`);

  // 扩展 background 的 fetch 带 JSON 体，会先发预检；演练服务统一放行
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type, accept',
    'access-control-allow-private-network': 'true',
  };
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors);
    res.end();
    return;
  }

  // 异常态演练路由（T5-1）。endpoint 前缀决定失败类型：
  //   /hang  → 永不响应，客户端 5s 超时
  //   /quota → 429 / 403，额度耗尽
  //   /empty → 200 但没有条目
  if (url.pathname === '/hang/hook') {
    console.log('[offline] /hang/hook → 挂起，等客户端超时');
    // 故意不结束响应；60s 后断开，避免连接堆积
    setTimeout(() => res.destroy(), 60_000).unref();
    return;
  }
  if (url.pathname === '/quota/hook') {
    res.writeHead(429, { ...cors, 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, reason: 'quota' }));
    console.log('[offline] /quota/hook → 429');
    return;
  }
  if (url.pathname === '/quota/neighbors') {
    res.writeHead(403, { ...cors, 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, reason: 'quota' }));
    console.log('[offline] /quota/neighbors → 403');
    return;
  }
  if (url.pathname === '/empty/neighbors') {
    res.writeHead(200, { ...cors, 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, data: { items: [] } }));
    console.log('[offline] /empty/neighbors → 0 条');
    return;
  }

  if (url.pathname === '/') {
    const links = [...ROUTES.keys()]
      .map((path) => `<li><a href="${path}">${path}</a></li>`)
      .join('');
    res.writeHead(200, { ...cors, 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><title>离线快照</title><h1>离线快照</h1><ul>${links}</ul>`);
    return;
  }

  const file = ROUTES.get(url.pathname);
  if (!file) {
    res.writeHead(404, { ...cors, 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }

  try {
    const body = readFileSync(join(samples, file));
    res.writeHead(200, { ...cors, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(body);
    // 只记路径与状态，不记内容（§0.7 同款纪律）
    console.log(`[offline] ${url.host}${url.pathname} → ${file}`);
  } catch (error) {
    res.writeHead(500, { ...cors, 'content-type': 'text/plain; charset=utf-8' });
    res.end(String(error));
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[offline] https://www.zhihu.com:${PORT} （需 Chrome 加 --host-resolver-rules 与 --ignore-certificate-errors）`);
});
