# P5 证据 · 稳定性与体验收口（2026-12-02）

取数由本地 CDP 脚本完成（脚本在 `tmp/`，临时不入库）。Chrome 151，`dist/` 为 `npm run build` 产物，`tmp/chrome-p5-*` 为干净 profile。页面一律来自 `samples/offline/` 的本地 HTTPS 快照（`node scripts/serve-offline.mjs`），不依赖公网与知乎线上页面。

## 文件

| 文件 | 内容 |
|---|---|
| `p5-cold.json` / `p5-cold-answer.png` | 5-3 冷启动：3 次 `dataset.mountedAt`（相对 navigationStart），桌宠与 greet 气泡 |
| `p5-demo.json` / `p5-demo-*.png` | 5-2 演示模式：关闭基线、`demo-off` 拒绝、四动作逐项、关闭后归零 |
| `p5-fail.json` | 5-1 异常态：`parse` / `timeout` / LLM `quota` / 知乎 `quota` / `empty` 的卡片类型与邻居降级文案 |
| `p5-fail-*.png` | 对应六张截图：parse、timeout、llm-quota、zhihu-quota、empty、webgl |
| `p5-webgl.json` | WebGL 不可用：徽标 `Canvas 2D 降级`、按钮 `仅 2D`、4 颗星 |
| `p5-retain.json` / `p5-clear-all.png` | 5-8：15 天前 key 清理前后、清空前后的字节数与空状态 |
| `p5-offline.json` / `p5-offline-*.png` | 5-6 断网：`navigator.onLine=false` 下的引子、足迹与足迹页 |
| `p5-narrow.json` / `p5-narrow-*.png` | 5-4 窄屏：1366×768 与 1093×614（125%）的气泡/桌宠/正文栏矩形 |
| `p5-frames.json` | 2-8 掉帧：六态切换 + 三次引子期间的长任务与帧间隔 |
| `p5-longrun.json` | 5-7 长时稳定：15 篇 × 2 分钟，逐篇堆内存、宿主/桌宠数量、页内异常 |

## 复现要点

1. `npm run build`；`node scripts/serve-offline.mjs` 起本地 HTTPS 服务（自签证书生成在 `tmp/offline-certs/`）。
2. Chrome 以 `--enable-unsafe-extension-debugging --ignore-certificate-errors "--host-resolver-rules=MAP www.zhihu.com 127.0.0.1:8443, MAP zhuanlan.zhihu.com 127.0.0.1:8443"` 启动，用 CDP `Extensions.loadUnpacked` 加载 `dist/`。
3. 页面：`https://www.zhihu.com/question/400000001/answer/111111111`、`https://zhuanlan.zhihu.com/p/700000001`、`/p/700000002`。
4. 演示模式与异常态触发都从 popup 页（`chrome-extension://<id>/popup/index.html`，后台标签打开）点按，经 background 中转打到文章页；popup 抢焦点会让文章页进入 hidden、IntersectionObserver 被节流，进度会停在 0。
5. 失败注入：`settings.proxyEndpoint` 指向 `https://127.0.0.1:8443/hang` / `/quota` / `/empty`；异常卡与邻居降级分别对应 `/hang/hook`、`/quota/hook`、`/quota/neighbors`、`/empty/neighbors`。
6. 清空验证：`window.__zhpetDash.bytes()` 读 `chrome.storage.local.getBytesInUse(null)`，清空前 7950 B → 清空后 0 B。

## 边界说明

- 六类异常态都是**真实请求失败**（演练服务返回 429/403/空列表，或连接挂起），不是改代码假装失败；解析失败用的是白名单内一个 404 空页。
- 冷启动数字是本机（无低端机），`mountedAt` 记的是宿主挂载时刻，比「桌宠首帧可见」略早，误差在一个 rAF 内。
- 帧率与长任务统计来自本机 144Hz 屏幕的 rAF 与 `PerformanceObserver('longtask')`，不等于人工 DevTools 判定。
- 长时稳定的堆内存来自 `HeapProfiler.collectGarbage` 后的 `Runtime.getHeapUsage.usedSize`，只反映 JS 堆，不含 GPU 纹理与图片缓存。
