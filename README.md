# 看山伴读

知乎长文陪伴 Chrome 扩展（MV3）：读到 30%–70% 时，由刘看山桌宠递上一个锚定原文、不剧透的引子。

- 计划与验收口径：`docs/plan.md`、`docs/scoring.md`
- 阶段分工：`docs/p1-division.md`
- 协作纪律：`AGENTS.md`（改代码前先读 §3 阶段锁与 §4 构建约束）

## 提交材料

| 材料 | 位置 |
|---|---|
| 可运行包（含安装说明） | `release/zhihu-kanshan-v0.1.0.zip`（按 AGENTS §4 不入库，随提交上传） |
| 线上代理（扩展默认已指向） | https://zhpet-hook-proxy.netlify.app（Netlify Functions，`/hook` 与 `/neighbors`） |
| 产品说明计划书 | `docs/proposal.md` |
| 安装与体验说明 | `docs/安装说明.md` |
| 代码仓库 | https://github.com/HAPPY-2277/zhihu |

## 截图

| 离开守护：点链接先按住，确认后才放行 | 足迹宇宙：分区是星系，帖子是星球 |
|---|---|
| ![离开守护小窗](docs/evidence/leave-guard/guard-window-520x400.png) | ![足迹宇宙](docs/evidence/P4/p4-normal-demo.png) |

## 当前状态（2026-12-07 交付）

> 交付快照：`npm run typecheck` 0 错误，`npm test` 379 例全绿（35 个文件），覆盖率 语句 93.76% / 分支 86.04% / 函数 96.57% / 行 97.28%，`npm run build` 通过；`content.js` 66.07 KB（gzip 24.04 KB）、`background.js` 7.85 KB；生产产物 `console.debug` 0 条。线上代理 `https://zhpet-hook-proxy.netlify.app` 已接通知乎直答（`*.workers.dev` 国内 DNS 被污染，Cloudflare 版仅作海外备用）。以下按阶段记录。

P5「稳定性与体验收口」已实现（留档 `docs/acceptance/P5.md`，证据 `docs/evidence/P5/`）：六类异常态各有明确提示与重试入口（解析失败 / 代理超时 / 模型额度 / 知乎额度 / 空数据 / WebGL 不可用）、popup 演示模式一总开关加四动作（强制触发 / 重置并灌种子 / 一键回放 / 强制降级，关闭后无残留）、三篇离线快照 + 本地 HTTPS 演练服务（断网全链路可演示）、足迹页「清空全部数据」两步确认（清空后字节数归零）、交付产物剔除调试日志（`content.js` 54KB < 150KB）、1366×768 与 125% 缩放的窄屏适配。

P4「足迹宇宙」已实现（验收留档见 `docs/acceptance/P4.md`）：会话采集（可见停留 + 最大进度 + 分区）、`footprints:YYYY-MM-DD` 分 key 攒批落盘、14 天清理、日聚合与 7 日趋势（纯函数 + 单测）、React + Three.js 星系视图（分区 = 星系、帖子 = 星球、半径 ∝ 停留、亮度 ∝ 完读率、轨道 = 当日时间轴）、入场动画 1.2s、Raycaster 拾取、Canvas 2D 降级（WebGL 不可用自动切）、本地规则画像 + 三条洞察、`zhihu_search` 邻居区（经代理，失败有降级文案）、演示数据一键灌入（独立 `demo:footprints` key + UI 标注）。

P1「地基」已收口并合回 `main`：A 侧（构建链、注入宿主、幂等 / SPA 生命周期、popup）与 B 侧（`selectors.ts` / `reader.ts`、进度与速率、单测）已合流，`npm run typecheck`、`npm test`（50 例）与 `npm run build` 均通过。

按用户 2026-12-01 指示，验收口径调整：1-5、1-7 改为用户口头确认，不再要求 DevTools 录屏/30s 实测；0-7、6-2、6-3、6-7/6-8 的视频部分同样改为口头确认。P6 演示视频仍按 M8 产出，只把“看片判定”改为口头确认。

P2「看山实体」已收口：六态状态机、GIF 双帧切换、气泡、拖拽与位置持久化、首次告知卡均在真实专栏页取过数，判据见 `docs/acceptance/P2.md`。

P3「引子引擎」已收口（2026-12-02，3-3 / 3-7 / 3-4 / 3-5 因无真实模型密钥记为例外，见 `docs/acceptance/P3.md` §7），采用本地 mock 通道（未配置代理，`source=template`）：离开意图检测（六信号 + 硬信号约束）、确定性门禁（锚定/剧透/去重/长度）、出站四字段白名单、Schema 硬校验、七步流水线（切片 → 张力点 → 生成 → 门禁 → 改写 → 缓存 → 降级）已落地，并接进 `content/index.ts`。真实知乎专栏页三个进度点各触发一次，产出三条不同引子，端到端 88–92ms、自有 console 零 error/零 warning（`docs/evidence/P3/hook-pipeline-machine-2026-12-01.md`）。

2026-12-02 补齐 P3 三项：持久缓存（`hookCache:<contentId>:<bucket>`，重进同页命中 179ms）、分寸限流（单篇 ≤2 次 + 全局 30 分钟冷却，真页验证 `per-content` / `global-cooldown` 两条拦截）、本地 HTTPS 代理代码（`server/`，未部署）。断网 / 503 / 超时三场景均降级出模板气泡，真实请求体抓包确认只有四字段。取数见 `docs/evidence/P3/hook-drill-2026-12-02.md`。真实模型延迟（3-3）、Schema 首次通过率（3-7）与 30 条人工盲评（3-4 / 3-5）因无密钥仍为「未验证」。

配置代理后即可切真实模型：`settings.proxyEndpoint` 填自建代理地址（只放地址，密钥只在服务端）。缺省不联网，走本地模板。

2026-12-03 增补（`docs/change-requests/pet-interaction-2026-12-03.md`）：调试面板换成圆润大字号并扩到十个动作，多出的四个是鼠标碰撞反应——碰头蹦跳喷火、碰身体挠痒打滚、碰脚起跑冲刺、碰手招手致意；巡演开关跑在 content 里，关掉面板也能连播，默认关闭且不参与评分（R03）。

2026-12-03 增补（`docs/change-requests/leave-guard-2026-12-03.md`）：点文章里的链接要去看别的页面时，**先把这次跳转按在文章页**（捕获阶段拦 `click`），读者仍停在原文；小窗确认「忍痛离开」后才跳到那个目标页面（`target=_blank` 的链接开新标签页），点「返回文章」则这次点击作废、位置不变。读者点到别的窗口 / 切标签页 0.9s 后，同样开一个 520×400、屏幕正中的独立小窗（知乎 modal 风格）问「确定要离开吗？」，附一句**逐字取自后文**的原话，两个按钮「返回文章」「忍痛离开」；点返回会把原标签页拉回前台并让桌宠挥手，点忍痛离开则本篇不再拦。单篇 2 次、90s 冷却、面板可一键关；小窗 20s 自动收起，读者自己点回文章也会安静关掉。

仍待处理：

- 契约 §2 引子 Schema、§3 storage key 仍是 v0.1 草案（新增字段均为可选，已登记修订）；
- 1-5、1-7 只有口头确认，无实测数据；
- P0 的 0-1 报名截图仍待补（按用户指示不阻塞 P1）；
- P3 回补项（等密钥 + A1）：3-3 真实 P95、3-7 真实 Schema 通过率、3-4/3-5 人工盲评；T3-2 部署（A2）。
- R06：模板 / 保底产出已在气泡上加「［演示］」前缀，演示模式在 popup 有独立标识（P5 已收口）。
- P5 已按例外收口（用户 2026-12-02 19:45 拍板）：4-3 人工录帧、4-7 部署后复跑、登录态回答页覆盖三项不记为通过，移交 P6 在材料里如实标注，详见 `docs/acceptance/P5.md` §8。
- P4：4-3 帧率需人工用 DevTools Performance 复核（机器侧 2s 平均 144fps、longtask 0）；4-7 的正式链路需部署代理并配 `ZHIHU_ACCESS_SECRET`（本轮用本地 HTTPS 演练服务 + 真实 `zhihu-cli` 搜索结果验证 UI，5 条真实结果）。

## 命令

```bash
npm install            # 首次
npm run dev            # dashboard 开发预览
npm run build:content  # → dist/content.js、dist/background.js + 拷贝 manifest.json
npm run build:dashboard# → dist/dashboard/、dist/popup/、dist/guard/
npm run build          # 两条链顺序执行，产出可加载的 dist/
npm run seed:footprints# 载入 dist、灌演示足迹并打开 ?demo=1 的足迹页（先 build）
npm run typecheck      # tsc --noEmit
npm test               # 纯函数层单测（离线，无需密钥）
npm run test:coverage  # 单测 + 覆盖率门禁（reader / selectors / pet / 足迹聚合）
node scripts/serve-offline.mjs  # 离线快照演练服务（https://127.0.0.1:8443，断网可用）
```

离线快照演示（断网、不依赖知乎线上页面）：`node scripts/serve-offline.mjs` 起本地服务，Chrome 加
`--host-resolver-rules="MAP www.zhihu.com 127.0.0.1:8443, MAP zhuanlan.zhihu.com 127.0.0.1:8443" --ignore-certificate-errors`，
打开 `https://www.zhihu.com/question/400000001/answer/111111111`。细节见 `samples/offline/README.md`。

加载扩展：Chrome → `chrome://extensions` → 开发者模式 → 加载已解压的扩展 → 选 `dist/`。Chrome 158 起命令行 `--load-extension` 已移除，自动化实测用 CDP `Extensions.loadUnpacked`（见 `docs/evidence/P1/A/README.md`）。

足迹宇宙：点扩展 popup 底部「打开足迹宇宙 →」，或直接访问 `chrome-extension://<扩展 id>/dashboard/index.html`。加 `?demo=1` 直接进演示视图；演示数据与真实足迹分 key 存放（`demo:footprints` vs `footprints:*`），页面右上角有「演示数据 · 非真实记录」标识。
知识图谱邻居需要配置 `settings.proxyEndpoint`（服务端 `/neighbors`，见 `server/README.md`）；未配置时邻居区显示降级说明，不会用假数据填充。

本地 HTTPS 代理演练（不部署、不联网；密钥只在进程环境里，扩展只填 `settings.proxyEndpoint`）：

```bash
openssl req -x509 -newkey rsa:2048 -nodes -days 2 \
  -keyout tmp/certs/dev-key.pem -out tmp/certs/dev-cert.pem \
  -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"

PROXY_MODE=fake node server/dev-server.ts   # fake | 503 | hang | real（real 需 LLM_API_KEY/LLM_MODEL）
curl -sk -X POST https://localhost:8443/hook -H 'content-type: application/json' \
  -d '{"action":"generate","payload":{"title":"t","paragraphs":["a"],"contentId":"0123456789abcdef","sessionId":"s"}}'
```

`server/` 部署（Cloudflare Workers）与生产密钥放法见 `server/README.md`，部署本身按 AGENTS §9 A2 另行申请。

## 目录

```
manifest.json                  MV3 清单（构建时拷进 dist/）
vite.content.config.ts         content → IIFE 单文件
vite.background.config.ts      background service worker → IIFE 单文件
vite.dashboard.config.ts       dashboard + popup（HTML 入口）
scripts/copy-manifest.mjs      构建后拷贝 manifest
scripts/copy-assets.mjs        构建后把 GIF 素材拷进 dist/assets/liukanshan
src/content/index.ts           注入入口、幂等挂载、SPA 生命周期
src/content/host.ts            Shadow DOM 宿主 #zhpet-host
src/content/selectors.ts       白名单、正文/标题/范围选择器（唯一存放处）
src/content/reader.ts          正文切段、进度、阅读速率、降级
src/content/pet/               六态状态机 machine、GIF 双帧 gif、气泡 bubble、拖拽 drag、样式
src/content/pet/actions.ts     碰撞分区与四个动作（头/身体/脚/手），纯函数可单测
src/content/notice.ts          首次使用告知卡（§0.7 三项内容 + 不再显示 / 停用）
src/content/anomaly.ts         异常态提示卡（解析失败 / 超时 / 额度 / 空数据，带重试入口）
src/shared/log.ts              调试日志开关（构建时注入 false，交付产物不留 console.debug）
src/content/settings.ts        settings 读写（告知卡已读、桌宠开关、代理地址、匿名 sessionId）
src/content/intent.ts          离开意图六信号评分（纯函数）
src/content/intent-dom.ts      六信号 DOM 适配（事件归一化）
src/content/hook.ts            引子七步流水线（切片/门禁/缓存/降级）
src/content/hook-cache.ts      引子持久缓存（hookCache:<contentId>:<bucket>，14 天 / 200 条上限）
src/content/limits.ts          分寸限流（单篇 ≤2 次、全局 30 分钟冷却）
src/content/hook-provider.ts   模型三步接口：本地 mock 与代理两种实现
src/shared/storage.ts          chrome.storage.local 薄封装（quota 失败可见）
server/handler.ts              代理请求处理（四字段入口、错误码、日志无正文）
server/llm.ts                  LLM 调用（temperature=0、超时预算、错误分类）
server/prompts.ts              prompt 版本与三段 system prompt
server/worker.ts               Cloudflare Workers 入口
server/dev-server.ts           本地 HTTPS 演练服务器（fake/503/hang/real）
src/content/leave-watch.ts     离开检测：blur / 切标签页 → 0.9s 延时判定
src/content/leave-guard.ts     守护限流判定（单篇 2 次 / 90s / 已表态离开）
src/content/leave-intent.ts    点链接时按住跳转（window 捕获阶段 + preventDefault）
src/shared/leave-target.ts     这次点击算不算离开：协议/同页/下载/newTab 判定
src/shared/teaser.ts           小窗原句抽取：逐字、限长、避结论（R01）
src/background/guard.ts        守护开窗：查重、定位、chrome.windows.create
src/guard/                     离开守护小窗页（520×400，返回文章 / 忍痛离开）
src/shared/content-id.ts       contentId = SHA-256(去参 URL) 前 16 位
src/shared/deterministic.ts    门禁纯函数：锚定 / 剧透 / 3-gram 去重 / 长度 / 语气
src/shared/outbound.ts         出站四字段白名单过滤器
src/shared/schema.ts           引子 JSON Schema 手写校验
src/background/proxy.ts        代理转发客户端（单 /hook、2.5s 超时、日志无正文）
src/background/neighbors.ts    邻居转发（/neighbors、4s 超时、只收知乎 https 链接）
src/shared/footprint.ts        足迹聚合纯函数：日汇总 / 阅读节奏 / 7 日趋势 / 过期 key
src/shared/footprint-store.ts  足迹落盘：内存攒批、5s flush、14 天清理
src/content/session-tracker.ts 会话采集：只算可见停留与最大进度，不采正文
src/dashboard/App.tsx          足迹页：三栏布局、日期切换、渲染器降级、演示数据开关
src/dashboard/interpret.ts     本地规则画像（≤40 字）+ 三条洞察，空数据只给引导
src/dashboard/seed.ts          演示足迹生成（固定种子，写 demo:footprints）
src/dashboard/scene/layout.ts  星系布局纯函数（3D / 2D 共用坐标与拾取）
src/dashboard/scene/scene3d.ts Three.js 渲染（入场 1.2s、Raycaster、轨道线、标签）
src/dashboard/scene/scene2d.ts Canvas 2D 降级渲染（同一套布局）
src/dashboard/neighbors.ts     邻居区客户端（background 转发，失败给结构化原因）
server/neighbors.ts            邻居接口（知乎搜索，密钥只在环境变量，日志不含 Query）
scripts/seed-footprints.mjs    一键演示：载入扩展 → 灌演示数据 → 打开 ?demo=1
src/popup/                     调试面板（快照 + 六态/动作点按 + 巡演开关 + 演示模式四开关 + 离开守护开关 + 足迹入口）
samples/offline/               三篇离线快照 HTML（回答页 + 两篇专栏），断网演示用
scripts/serve-offline.mjs      离线快照本地 HTTPS 服务（host 解析映射，白名单不放宽）
tests/content/                 reader / selectors / 桌宠 / 意图 / 引子流水线 / 限流 / 缓存 / 会话采集 / 离开守护单测
tests/background/              代理转发与邻居转发单测（请求体四键、超时、日志无正文）
tests/server/                  代理 handler 与邻居接口单测（错误码、映射、降级）
tests/dashboard/               画像 / 布局 / 格式化 / 演示数据单测
tests/shared/                  deterministic / outbound / schema / storage / footprint 单测
src/shared/types.ts            正文数据类型与 ReaderSnapshot 契约（v0.1）
src/shared/messages.ts         content/background/popup 消息常量
src/background/index.ts        无状态转发 history 变化
docs/evidence/P1/A/            A 侧验收证据
```

## 依赖理由

| 依赖 | 用途 | 为什么不用替代 |
|---|---|---|
| `vite` | 双构建链（content/background IIFE + dashboard/popup 应用） | `plan.md` §1.1 选型；不用 Plasmo（抽象重、报错难定位）、不用 CRXJS 2（beta、MV3 HMR 不稳） |
| `typescript` | `strict: true` 类型检查 | 契约与纯函数层需要编译期约束 |
| `@types/chrome` | `chrome.*` API 类型 | MV3 API 无官方类型包替代 |
| `vitest` + `@vitest/coverage-v8` | 纯函数层单测与覆盖率门禁（>90%） | 与 Vite 同链，不额外引构建器 |
| `jsdom` | 无头 DOM 环境跑 reader 单测 | 浏览器实测另用真实 Chrome，不在 CI 内起浏览器 |
| `react` / `react-dom` | 足迹页（dashboard）组件与状态 | 仅 dashboard 引入；content 仍原生 DOM + 状态机，避免把 React 拖进 150KB 的内容脚本 |
| `three` + `@types/three` | 足迹页 3D 星系与拾取 | 仅 dashboard 引入；2D 降级用原生 Canvas，不依赖 WebGL |
| `@vitejs/plugin-react` | dashboard 的 JSX 转换 | 与既有 Vite 链一致，不另起打包器 |

`dist/`、`tmp/`、`node_modules/` 不入库，见 `.gitignore`。
