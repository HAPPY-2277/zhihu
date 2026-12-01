# P3 真页演练证据 · 2026-12-02

> 目的：把 3-6（缓存 ≤200ms）、3-8（断网 / 503 / 超时）、3-10（第 3 次触发被拦）、3-11（出站仅四字段、日志无正文）从单测推进到**真实扩展 + 真实知乎长文 + 真实 HTTPS 代理**的实测。
> 所有数字来自 `tmp/p3-scenario.mjs` 的输出；原始记录（已裁掉与结论无关的页面日志）见本目录 `p3-scenario-*.json`。

## 1. 环境

| 项 | 值 |
|---|---|
| 扩展 | `dist/`（`npm run build` 产物；`content.js` 39860 B、`background.js` 1707 B），Chrome 以 `Extensions.loadUnpacked` 加载，id `fhhnhgkdfoboddnkjeoonhajighihggi` |
| 页面 | `https://zhuanlan.zhihu.com/p/713794852`（「【2024.09】Llama 3 Tech Report Note」，233 个 `<p>`，contentId `1da8057f7721b342`） |
| 代理 | 本地 `server/dev-server.ts`，`https://localhost:8443`，自签证书（`tmp/certs/`），`--ignore-certificate-errors` |
| 触发 | 滚到页面 70% → 停 1.6s → 滚回顶部 → 450ms 后派发 `mousemove(y=220)`，再 120ms 派发 `mouseout(y=0, relatedTarget=null)`。意图得分 rewind 0.30 + mouseout 0.35 = 0.65 ≥ 0.6 |
| 推进方式 | `Page.bringToFront` + `document.visibilityState` 轮询；每次触发前强制文章页在前台 |

## 2. 演练脚本踩过的坑（写给下一位）

1. **后台标签的定时器被 Chrome 节流到分钟级**：`await sleep(50)` 实际跨 1–20s，12s 的轮询跑了 240s；更致命的是 `mousemove` 与 `mouseout` 相隔「120ms」实际隔了 2 分钟，`pointerSpeed` 算出来 0 px/s，硬信号丢失 → 不触发。表现是「有时能出、有时 15s 超时」，不是产品 bug。修法：每次新建 target 与每次触发前 `Page.bringToFront`，并轮询 `visibilityState === 'visible'`。
2. **Windows 上 `chrome.kill()` 只杀主进程**：子进程继续占着 profile 与窗口，下一轮 CDP 端口连到旧实例。修法：`taskkill /PID <pid> /T /F`（MSYS 下要 `MSYS_NO_PATHCONV=1`，否则 `/PID` 被当路径改写）。
3. **无头 Chrome 直接开知乎会拿到空白页**（`paragraphs=0`、`title=''`）。修法：`--headless=new` + 伪装同版本桌面 UA + `--disable-blink-features=AutomationControlled`；此后 `visibilityState=visible`、定时器不节流、不再弹窗。这也是本目录全部数据改用无头采集的原因。
4. **`Page.reload` 后旧执行上下文会挂住 `Runtime.evaluate`**：改用 `Page.navigate` + 固定等待，并把「必须在页面加载前写入的 storage」提前到打开文章页之前——content script 在 bootstrap 时把 `hookLimits` 读进内存，页面打开后再改 storage 不会被感知（这是验收 3-10 第一次演练把「冷却」跑成「放行」的原因）。

## 3. 场景结果

| 场景 | 步骤 | 关键 `data-hook-*` | 耗时 | 结论 |
|---|---|---|---|---|
| `show` | 70% 触发一次 | `source=llm`、`degraded=`、`cached=false`、`steps=slice:0,cache!:0,tension:12,generate:6,schema:0,gate:1,rewrite:5` | 177 ms | HTTPS 代理端到端接通（fake 上游） |
| `cache` |① 70% 触发并落盘；② 重进同页（把 `lastShownAt` 改老放行冷却）再触发 | ② `cached=true`、`steps=slice:0,cache:0`（未调 provider） | ② **179 ms** | 3-6 跨页持久缓存命中，≤200ms |
| `blocked-cooldown` | ① 真触发；② 重进同页再真触发 | ② `hookBlocked=global-cooldown`、`hookCount=1` | 187 ms | 3-10 全局 30 分钟冷却拦截（真实触发，非构造） |
| `blocked-per-content` | 打开页面前预置 `hookLimits.byContent[contentId].count=2`，再真触发 | `hookBlocked=per-content`、`hookCount=2` | 188 ms | 3-10 单篇第 3 次拦截 |
| `fail503` | 代理 `PROXY_MODE=503` | `source=template`、`degraded=provider-error`、`steps=…,tension!:15,gate:1` | 174 ms | 3-8 503 出气泡 |
| `offline` | 停掉 dev-server（连接被拒） | `source=template`、`degraded=provider-error` | 179 ms | 3-8 断网出气泡 |
| `hang` | 代理 `PROXY_MODE=hang`（不回包） | `source=template`、`degraded=timeout`、`steps=…,tension!:908,gate:2` | 1054 ms | 3-8 超时出气泡（张力点步骤先超时降级，整链未到 2.5s 预算就收口） |

三个降级场景的 `bubble` 均非空（模板真诚版），无白屏、无静默失败。

## 4. 3-11 出站四字段

`server/dev-server.ts` 以 `DRILL_LOG_KEYS=1` 只打印键名、不打印值，抓到的真实请求体：

```json
{"drill":"503","request":{"topKeys":["action","payload"],"payloadKeys":["title","paragraphs","contentId","sessionId"]}}
```

- 顶层只有 `action` + `payload`；payload 只有 `title / paragraphs / contentId / sessionId`，与 `docs/contracts.md` §0.7 一致。
- 代理日志只有 `{drill, method, path, status, ms}`；`request` 行只有键名。正文、标题、段落值均未出现在日志中。

## 5. 仍未验证

- **3-3 延迟 P95**：只有 fake 上游（单次 174–188ms），无真实模型；P95 需真实调用 30 次。
- **3-7 Schema 首次通过率**：fake 草稿固定合法，`schema:0` 不能代表真实模型的 98% 门槛；`schema:1`（重试一次）只出现过一次，样本不足。
- **3-4 / 3-5 的 30 条人工盲评**：按用户决定（2026-12-02）等真实模型接通后再做。
- **真实网络环境断网**：`offline` 场景用的是「本机连接被拒」，不是物理断网；代理未部署（A2 未批），公网路径未演练。
- **R06 演示标注**：fake 代理返回的草稿会被 UI 当作普通 `source=llm` 引子展示，没有「演示模式」标记；正式演示前必须补，或只用于自动化演练。
