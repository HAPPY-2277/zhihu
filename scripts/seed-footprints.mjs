// T4-8 一键演示：加载 dist 扩展、灌入演示足迹、打开 ?demo=1 的足迹页并留在前台。
// 演示数据只写 demo:footprints，不碰真实 footprints:*（R06）。
// 用法：npm run seed:footprints（先 npm run build；Chrome 路径可用 CHROME_PATH 覆盖）
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME =
  process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const EXT = join(process.cwd(), 'dist');
const PORT = Number(process.env.CDP_PORT ?? 9360);
const PROFILE = mkdtempSync(join(tmpdir(), 'zhpet-seed-'));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (!existsSync(join(EXT, 'manifest.json'))) {
  console.error('没有找到 dist/manifest.json，先跑 npm run build。');
  process.exit(1);
}
if (!existsSync(CHROME)) {
  console.error(`找不到 Chrome：${CHROME}\n可用 CHROME_PATH 指定。`);
  process.exit(1);
}

const chrome = spawn(
  CHROME,
  [
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    '--enable-unsafe-extension-debugging',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1440,900',
    'about:blank',
  ],
  { stdio: 'ignore' },
);

async function waitForDevtools() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (response.ok) return response.json();
    } catch {}
    await wait(400);
  }
  throw new Error('Chrome DevTools 未就绪');
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.addEventListener('open', () =>
      resolve({
        send(method, params = {}) {
          return new Promise((res, rej) => {
            const msgId = ++id;
            pending.set(msgId, { res, rej });
            ws.send(JSON.stringify({ id: msgId, method, params }));
          });
        },
        close: () => ws.close(),
      }),
    );
    ws.addEventListener('error', reject);
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
      }
    });
  });
}

async function evaluate(cdp, expression, awaitPromise = false) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise,
    returnByValue: true,
    userGesture: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  }
  return result.result.value;
}

try {
  const version = await waitForDevtools();
  const browser = await connect(version.webSocketDebuggerUrl);
  const loaded = await browser.send('Extensions.loadUnpacked', { path: EXT });
  const extensionId = loaded.id ?? loaded.extensionId;
  browser.close();

  const url = `chrome-extension://${extensionId}/dashboard/index.html`;
  const tab = await (
    await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })
  ).json();
  const cdp = await connect(tab.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await wait(1600);

  // 点页面上的按钮，走的是与用户完全相同的灌入路径（seedDemo → demo:footprints）
  const clicked = await evaluate(cdp, 'document.querySelector("#seed-demo")?.click() ?? null');
  void clicked;
  await wait(1500);
  await cdp.send('Page.navigate', { url: `${url}?demo=1` });
  await wait(1800);
  const stars = await evaluate(cdp, 'window.__zhpetDash?.stars ?? 0');
  const badge = await evaluate(cdp, 'document.querySelector("#demo-badge")?.textContent ?? ""');
  console.log(`已灌入演示数据：${stars} 颗星球，标识「${badge}」。`);
  console.log('足迹页已打开；关掉 Chrome 窗口即结束（演示数据只在这个临时 profile 里）。');
  cdp.close();
  // 不主动关 Chrome：留着让演示者直接看页面
  chrome.on('exit', () => process.exit(0));
} catch (error) {
  console.error(String(error?.message ?? error));
  chrome.kill();
  process.exit(1);
}
