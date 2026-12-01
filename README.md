# 看山伴读

知乎长文陪伴 Chrome 扩展（MV3）：读到 30%–70% 时，由刘看山桌宠递上一个锚定原文、不剧透的引子。

- 计划与验收口径：`docs/plan.md`、`docs/scoring.md`
- 阶段分工：`docs/p1-division.md`
- 协作纪律：`AGENTS.md`（改代码前先读 §3 阶段锁与 §4 构建约束）

## 当前状态（2026-12-01 16:20）

P1「地基」已收口并合回 `main`：A 侧（构建链、注入宿主、幂等 / SPA 生命周期、popup）与 B 侧（`selectors.ts` / `reader.ts`、进度与速率、单测）已合流，`npm run typecheck`、`npm test`（50 例）与 `npm run build` 均通过。

按用户 2026-12-01 指示，验收口径调整：1-5、1-7 改为用户口头确认，不再要求 DevTools 录屏/30s 实测；0-7、6-2、6-3、6-7/6-8 的视频部分同样改为口头确认。P6 演示视频仍按 M8 产出，只把“看片判定”改为口头确认。

P2「看山实体」已收口：六态状态机、GIF 双帧切换、气泡、拖拽与位置持久化、首次告知卡均在真实专栏页取过数，判据见 `docs/acceptance/P2.md`。

P3「引子引擎」进行中，采用本地 mock 通道（未配置代理，`source=template`）：离开意图检测（六信号 + 硬信号约束）、确定性门禁（锚定/剧透/去重/长度）、出站四字段白名单、Schema 硬校验、七步流水线（切片 → 张力点 → 生成 → 门禁 → 改写 → 缓存 → 降级）已落地，并接进 `content/index.ts`。真实知乎专栏页三个进度点各触发一次，产出三条不同引子，端到端 88–92ms、自有 console 零 error/零 warning（`docs/evidence/P3/hook-pipeline-machine-2026-12-01.md`）。缓存落盘、代理部署与真实模型、单篇限流（3-10）尚未做，详见 `docs/acceptance/P3.md`。

配置代理后即可切真实模型：`settings.proxyEndpoint` 填自建代理地址（只放地址，密钥只在服务端）。缺省不联网，走本地模板。

仍待处理：

- 契约 §2 引子 Schema、§3 storage key 仍是 v0.1 草案（新增字段均为可选，已登记修订）；
- 1-5、1-7 只有口头确认，无实测数据；
- P0 的 0-1 报名截图仍待补（按用户指示不阻塞 P1）；
- P3 待做：T3-6 缓存落盘、T3-7 三场景真实演练、T3-9 分寸限流、T3-2 代理与真实 LLM（等 A1/A2）、3-4/3-5 人工盲评。

## 命令

```bash
npm install            # 首次
npm run dev            # dashboard 开发预览
npm run build:content  # → dist/content.js、dist/background.js + 拷贝 manifest.json
npm run build:dashboard# → dist/dashboard/、dist/popup/
npm run build          # 两条链顺序执行，产出可加载的 dist/
npm run typecheck      # tsc --noEmit
npm test               # 纯函数层单测（离线，无需密钥）
npm run test:coverage  # 单测 + 覆盖率门禁（reader / selectors / pet 纯函数部分）
```

加载扩展：Chrome → `chrome://extensions` → 开发者模式 → 加载已解压的扩展 → 选 `dist/`。Chrome 158 起命令行 `--load-extension` 已移除，自动化实测用 CDP `Extensions.loadUnpacked`（见 `docs/evidence/P1/A/README.md`）。

## 目录（P2 实际）

```
manifest.json                  MV3 清单（构建时拷进 dist/）
vite.content.config.ts         content → IIFE 单文件
vite.background.config.ts      background service worker → IIFE 单文件
vite.dashboard.config.ts       dashboard + popup（HTML 入口）
scripts/copy-manifest.mjs      构建后拷贝 manifest
scripts/copy-assets.mjs        构建后把六段 GIF 拷进 dist/assets/liukanshan
src/content/index.ts           注入入口、幂等挂载、SPA 生命周期
src/content/host.ts            Shadow DOM 宿主 #zhpet-host
src/content/selectors.ts       白名单、正文/标题/范围选择器（唯一存放处）
src/content/reader.ts          正文切段、进度、阅读速率、降级
src/content/pet/               六态状态机 machine、GIF 双帧 gif、气泡 bubble、拖拽 drag、样式
src/content/notice.ts          首次使用告知卡（§0.7 三项内容 + 不再显示 / 停用）
src/content/settings.ts        settings 读写（告知卡已读、桌宠开关、代理地址、匿名 sessionId）
src/content/intent.ts          离开意图六信号评分（纯函数）
src/content/intent-dom.ts      六信号 DOM 适配（事件归一化）
src/content/hook.ts            引子七步流水线（切片/门禁/缓存/降级）
src/content/hook-provider.ts   模型三步接口：本地 mock 与代理两种实现
src/shared/content-id.ts       contentId = SHA-256(去参 URL) 前 16 位
src/shared/deterministic.ts    门禁纯函数：锚定 / 剧透 / 3-gram 去重 / 长度 / 语气
src/shared/outbound.ts         出站四字段白名单过滤器
src/shared/schema.ts           引子 JSON Schema 手写校验
src/background/proxy.ts        代理转发客户端（单 /hook、2.5s 超时、日志无正文）
src/popup/                     调试面板（title/总字数/进度/速率/段落数/桌宠状态 + 六态点按）
tests/content/                 reader / selectors / 桌宠 / 意图 / 引子流水线单测
tests/background/              代理转发单测（请求体四键、超时、日志无正文）
src/dashboard/                 足迹宇宙占位入口（P4 建设）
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

`dist/`、`tmp/`、`node_modules/` 不入库，见 `.gitignore`。
