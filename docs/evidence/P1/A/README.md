# P1 / A 侧证据（2026-11-30）

- 分支：`feat/p1-skeleton`（未提交，工作区改动）
- 构建：`npm run build` 成功；`dist/content.js` 1439 B、`dist/background.js` 328 B、popup 资源 1.42 KB CSS + 3.13 KB JS
- Chrome：158.0.8127.37（Windows），扩展 id `fhhnhgkdfoboddnkjeoonhajighihggi`
- 扩展加载方式：CDP `Extensions.loadUnpacked`，`--enable-unsafe-extension-debugging`
- 复现脚本：`tmp/p1-verify2.mjs`（不入库；依赖本机 Chrome 与网络）

## 实测结果

| 编号 | 判定方法 | 实测结果 | 通过 |
|---|---|---|---|
| 1-1 | 扩展注入后 `#zhpet-host` 数；SPA 跳转 5 次（5 个不同回答 URL）后再数 | 基线 0 → 注入后 1；5 次跳转均为 1；跳到问题聚合页 0；跳回回答页 1 | ✅ |
| 1-6 | 未装扩展与装扩展各取 `getComputedStyle(document.body)` 19 项属性 | diff 为空（19/19 完全一致），`body` 宽度、字体、颜色、边距均未变 | ✅ |
| 1-5（证据，待人工判定） | 同一页面滚动 10s，PerformanceObserver `longtask` | 无扩展基线：7 条，最大 310 ms（页面自身广告/首屏）；装扩展后：0 条；两次 `scrollMax` 均 1065.6 px | ⚠️ 待人工复核 |
| 1-7（部分） | 打开 popup 读取面板文案 | 显示「未就绪」+ 原因「阅读器未就绪…等待 B 的 reader 合流」；未出现白屏 | ⚠️ 实时数值待 B 的 reader |

## 文件

- `p1-a-verify.json`：完整原始结果（宿主、样式 diff、SPA、长任务、popup、页面报错按阶段计数）
- `1-1-host-count.txt`：1-1 原始计数
- `1-6-body-style-diff.json`：注入前后 body 计算样式
- `1-5-longtasks.json`：两组长任务对照
- `answer-injected.png`、`answer-after-scroll.png`、`answer-after-spa-jumps.png`、`zhuanlan-injected.png`、`popup.png`

## 集成分支复测（2026-11-30 21:40，`feat/p1-integration`）

- 构建：`npm run build` 成功；`dist/content.js` 7.75 KB（gzip 3.53 KB）、`dist/background.js` 0.32 KB
- 浏览器：Chrome 158.0.8127.37；因系统代理 `127.0.0.1:7897` 对知乎 TLS 握手失败（`ERR_CONNECTION_CLOSED`），改用 `--no-proxy-server` 直连
- 脚本：`tmp/integration-smoke.mjs`；原始结果 `integration-smoke.json`
- 1-1 复测：长专栏页 `zhuanlan.zhihu.com/p/20635074` 注入后宿主 1（父节点 `HTML`、Shadow DOM 存在）；`history.pushState` 连跳 5 个 `/p/` 地址每次都保持 1；跳到非目标页 0、跳回 1；未登录短回答 0（1-9 行为）
- 1-7 部分：同页 popup 显示「运行中」，title、总字数 1378、进度 0.0%、速率 0.0 字/秒、段落数 18 均为实时值；控制台无 `content.js`/`background.js` 报错
- 未覆盖：三类页面各停 30s 的人工判定、1-5 人工复核

## 限制

- 未登录知乎，回答页顶部有登录弹窗；宿主 `rect` 为 0×0（P1 只挂空宿主，桌宠在 P2 才有内容），不影响 1-1/1-6。
- 长任务对照组第二遍页面资源已缓存，7→0 不能解读为「扩展让页面更快」；只能说明本轮 10s 滚动中未观察到扩展引入的 >50ms 长任务。
- 页面本身报错（广告 403/CORS/CSP/MMKV）在装扩展前后数量基本一致（13–14 条/页），未发现引用 `content.js`/`background.js` 的报错。
- 1-1/1-6 由 agent 实测；1-5、1-7 的最终判定按分工归人类。
