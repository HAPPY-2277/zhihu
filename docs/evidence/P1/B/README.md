# P1 / B 侧证据（2026-11-30）

- 分支：`feat/p1-integration`（从 A 的 `feat/p1-skeleton` 开出，已合入 B 的 `feat/p1-reader`）
- 构建：`npm run build` 成功；`dist/content.js` 7.75 KB（gzip 3.53 KB）、`dist/background.js` 0.32 KB，content 产物 < 150 KB 上限
- 环境：Windows 11 + Chrome 151.0.7922.109（有头），扩展 `cpioalpanpgkfnonbpngiiceejdhljaf`
- 复现脚本：`tmp/p1-verify-b.mjs`（不入库；依赖本机 Chrome 9222 调试口与网络）
- 未登录知乎。**回答页未登录只给约 700 字预览**，故 1-3 的三篇长文改用专栏页（专栏页给全文）

## 实测结果

| 编号 | 判定方法 | 实测结果 | 通过 |
|---|---|---|---|
| 1-3 | 3 篇专栏长文，读 `ReaderSnapshot`，与 `.RichText` 可见正文（去空白字符数）比偏差 | ①p/713794852：158 段 / 18975 字 / 可见 18887 / 偏差 **0.47%**；②p/710780476：38 段 / 5964 字 / 可见 6007 / **0.72%**；③p/691814702：111 段 / 9350 字 / 可见 9234 / **1.26%** | ✅ |
| 1-4 | 同一篇滚到顶 / 中 / 底 / 回到 30%，读 `progress` | 0% → 30.0% → 100% → 100%，全程单调非减 | ✅ |
| 1-8 | `document_start` 起每 50ms 抹掉 class 里的 `RichText`，刷新回答页 | 页面不崩（body 正常），日志出现「正文选择器全部落空，已降级到 document.body」，快照改从 body 切出 44 段 | ✅ |
| 1-9 | 短回答（可见 119 字 / 1 段 / 无「展开阅读全文」） | `ok:false, reason:'short'`，`#zhpet-host` 数量 0，body 正常 | ✅ |

原始数据：`p1-b-verify.json`（含每页 title、tabId、快照、DOM 基线、console）。构建 / 类型 / 覆盖率输出：`build.txt`、`typecheck.txt`、`coverage.txt`。

## 本轮修掉的三个真问题（都是实测暴露的）

1. **正文只取 `p`，漏掉列表**：一篇专栏 9234 字里 7492 字在 `li`，只数 `p` 偏差 86%。改为块级组合选择器 `p, li, h1-h6, pre, figcaption`，并按「外层块不重复计数」去嵌套。
2. **同页多个 `.RichText` 混算**：回答页同屏有本回答 + 其它回答 + 推荐，一篇 121 字的短回答被算成 43 段 3219 字（1-9 直接失败）。改为按 URL 里的 `answerId` 匹配 `.AnswerItem[data-zop]` 收窄范围，专栏页收窄到 `.Post-RichTextContainer`。
3. **正文异步渲染导致误判 + 误降级**：`document_idle` 时正文还没渲染，body 兜底会拿到导航噪声并且"合格"，此后不再重解析。改为：降级结果只作临时值，3s 内每 200ms 重试，拿到真容器立刻生效；窗口到点才认降级结果。

## 单测与覆盖率

- `npm test`：50 例全绿（`selectors.test.ts` 10 + `reader.test.ts` 40）
- `npm run test:coverage`：All 93.31% 语句 / 85.51% 分支 / 97.82% 函数 / 96.75% 行；`reader.ts` 93.35 / 84.50 / 97.67 / 97.18，`selectors.ts` 100/100/100/100
- 单测从 `src/content/*.test.ts` 迁到 `tests/content/*.test.ts`，对齐 A 的 `vitest.config.ts`（`include: tests/**/*.test.ts`）

## 限制

- 未登录环境下回答页被截断为预览，1-3 只在专栏页取证；回答页的长文表现需在登录态或人工复核时补测。
- 1-4 只测了一篇（p/713794852，33827px 高）；中段读数为 30%，因为一次跳转 1.6 万像素时 IntersectionObserver 只回调跨越阈值的段落，符合预期但不是"线性"。
- 1-8 的降级是用「真删 RichText class」模拟选择器失效，不是知乎改版本身。
- 1-5（长任务）、1-7（三类页面控制台）仍归人判定，B 侧未跑。
