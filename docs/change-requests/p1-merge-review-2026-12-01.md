# P1 合并前复核清单（2026-12-01）

> 用途：`feat/p1-integration` → `main` 合并前的自检快照，供你在合之前过一眼。**本文不替代你的合并操作**，按 `AGENTS.md` §9 A4，合并与推送仍由你执行或授权。

## 1. 合并范围

- 源：`feat/p1-integration` @ `d321607`
- 目标：`main` @ `f7f1a5d`
- 规模：14 个提交、46 个文件、+5913 / −3
- 提交（新→旧）：
  ```
  d321607 docs: 留档 P1 B 侧四项实测与交接请求
  35be5ba test: 单测迁到 tests 并纳入覆盖率门禁
  8a413ed feat: 接入 reader 并按回答/文章收窄正文范围
  e12a191 Merge branch 'feat/p1-reader' into feat/p1-integration
  daf8ccb merge: 合入 P1 契约 v0.1
  32f3117 docs: 同步 P1 目录表与构建命令
  301284f docs: 记录 P1 A 侧实测证据
  3c8afbc feat: 搭起 P1 构建链与注入骨架
  a213c8d docs: 复跑 B 侧单测并更新覆盖数字
  0c427db fix: 避免速率窗口基线退得过早
  cd1c49d docs: 成员 B 会签 §1 正文数据结构 v0.1
  a9d3345 docs: 留档 B 侧单测与 1-2 判定证据
  2ade669 feat: 实现正文切段与阅读进度采集
  5da79cf docs: 定义 P1 三份接口契约与共享类型 v0.1
  ```

## 2. 内容分组（46 个文件）

| 组 | 文件 | 说明 |
|---|---|---|
| 构建链 | `package.json`、`package-lock.json`、`tsconfig.json`、`vite.*.config.ts`、`manifest.json`、`scripts/copy-manifest.mjs` | 三条 Vite 链 + manifest 拷贝；lock 2054 行是正常体量 |
| 注入 | `src/content/index.ts`、`host.ts` | 宿主挂 `documentElement`、`webNavigation` 主信号 + 200ms 轮询 |
| 解析 | `src/content/selectors.ts`、`reader.ts` | 选择器单一定义处；reader 635 行（切段 / 进度 / 速率 / 异常） |
| 契约 | `src/shared/types.ts`、`messages.ts`、`docs/contracts.md` | `ReaderSnapshot` 契约 v0.1 |
| 占位 | `src/dashboard/`、`src/popup/`、`src/background/` | dashboard 只有空页面；popup 是调试面板；background 无状态转发 |
| 测试 | `tests/content/*.test.ts`、`vitest.config.ts` | 50 例；含覆盖率门禁 |
| 留档 | `docs/acceptance/P0.md`、`P1.md`、`docs/evidence/P0/`、`docs/evidence/P1/`、`docs/p1-division.md`、`docs/change-requests/` | 含 A 侧 6 张截图（约 950KB） |

## 3. 自检（2026-12-01 10:03 复跑，本机）

| 项 | 结果 |
|---|---|
| `npm run build` | 成功；`dist/content.js` 7.75 KB（gzip 3.53 KB）、`dist/background.js` 0.32 KB、`dist/manifest.json` 已落位 |
| `npm run typecheck` | 0 错误 |
| `npm test` | 50 例全绿（selectors 10 + reader 40） |
| `test:coverage` | 93.31 语句 / 85.51 分支 / 97.82 函数 / 96.75 行 |
| `git diff --check` | 无空白错误 |
| 敏感串 | `grep -rEl "sk-[A-Za-z0-9]\|Access Secret" dist/ src/` → 0 命中；P1 还没写过 storage，只有 `StorageKey` 类型（`settings` / `sessionId` / 足迹日 key / 引子缓存 key），不含密钥 |

## 4. 合并前必须确认的四件事

1. **远端是否已前进**：本地 `git fetch` 不通（SSH 22 端口 connection reset），`origin/main` 显示仍是 `f7f1a5d` 但无法证实。合并前请先 `git fetch` 确认 `origin/main` 没有新提交，否则会出现"合完再落一笔别人的改动"。
2. **1-5、1-7 未人工判定**：机器取数已补（`docs/evidence/P1/1-5-1-7-machine-2026-12-01.md`），但仍需你在 DevTools 面板复核一次。合并本身不阻塞，**但阶段锁的解冻要靠这两条**——合并 ≠ P1 验收通过。
3. **`AGENTS.md` 有未提交改动**：改了两处已过期事实（§1.2「无 git / 无 package.json / 无 src」、§4「content.js 1.43 KB」），按 §9 末条注明日期与原因。这笔要不要进合并由你定，我没提交。
4. **`docs/change-requests/p1-b-to-a.md` 里的复核请求已失效**：分工取消后没人扮演 A，其中"请 A 确认 host 可空 / reader 可空"需你以验收方身份给一句结论，否则那段悬空。

## 5. 建议命令（你执行）

```bash
git fetch origin
git log --oneline origin/main -3            # 确认没前进
git checkout main
git merge --no-ff feat/p1-integration
npm ci                                      # 验证 lock 可装
npm run build && npm test
```

合完建议立刻打一个 `v0.1.0-p1` tag，方便回滚到 P1 收口点。

## 6. 不合入的东西

`tmp/`（含本轮验收脚本与 chrome 配置目录）、`dist/`、`coverage/`、`node_modules/` 都已在 `.gitignore` 内。验收脚本 `tmp/p1-accept-15-17.mjs` 若想长期留用，建议在 P5 收口时迁到 `scripts/` 并纳入 README，现在不入库。
