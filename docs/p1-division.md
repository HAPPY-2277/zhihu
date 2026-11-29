# P1 地基 · 两人分工与合并验收方案

- 阶段：P1 地基：骨架 / 解析 / 进度（计划日 2026-11-30）
- 依据：`docs/plan.md` §5、§2.1、§15；`AGENTS.md` §1–§9
- 文档性质：**分工与验收计划，不是验收记录**。P1 目前尚未开始，本文不构成任何验收结论。
- 适用：两位实施者（下称成员 A、成员 B）+ 人类验收者。若两位均为编码 agent，【人工】项仍须由人类判定。

一句话版本：**A 负责“装得上、跳得转、看得见”，B 负责“切得准、算得对、契约稳”；11:00 骨架合流，18:00 功能合流，20:00 冻结验收，24:00 契约冻结并出阶段结论。**

---

## 0. 开工门禁（不满足则不得写 P1 代码）

| 门禁 | 现状 | 不满足时 |
|---|---|---|
| P0 的 0-1～0-7 全绿，`docs/evidence/P0/` 证据齐全 | 0-3～0-6 已实测；**0-1、0-2、0-7 仍待人工证据**（见 `docs/acceptance/P0.md`） | 只做本文档与验收准备，MUST NOT 创建 `package.json`、`src/`、`dist/`；先向用户报告缺口 |
| A3：新增 npm 依赖（vite、typescript、vitest、`@types/chrome` 等）获批 | 未申请 | A 在 09:15 前一次性提交依赖清单、理由、回退成本，等批准 |
| A4：本阶段分支、提交、合并、推送授权 | 仓库已有 `origin`，P0 有提交；P1 授权范围未单独确认 | A 在 09:15 前一并申请：允许建 `feat/p1-*`、commit、合回 `main`；是否 push 单独确认 |
| 基线提交 | 记录 `git rev-parse --short HEAD` 到 `docs/acceptance/P1.md` | 无基线不合并 |

> P0 未全绿时开工，属违反 `AGENTS.md` §3 阶段锁。此时可做的是：确认依赖、确认验收文章清单、把本文档评审完，不写业务代码。

---

## 1. 分工原则（先定规则，再分任务）

1. **文件级所有权**：每个文件只有一个写入者；另一人只读、只 review，MUST NOT 直接改。需要对方文件变更时，发“变更请求 + 目标签名”，由所有者改。
2. **契约先行**：11:00 前冻结正文数据类型（v0.1，供联调）；24:00 前三份契约全部定稿（v1.0），此后只允许新增可选字段，破坏性变更 MUST 先提问（`docs/plan.md` §0.8.4）。
3. **单一集成人**：A 是 `main` 的唯一合并执行人；B 是 A 分支的 review 人，A 是 B 分支的 review 人。两人 MUST NOT 同时向 `main` 合并。
4. **只在合并窗口动 `main`**：11:00、18:00、20:00 三个窗口；窗口外只在自己的 `feat/*` 分支提交。20:00 后只允许 `fix:` 提交，且每笔都要重跑受影响验收项。
5. **不做对方的事，也不提前做后面阶段的事**：P1 不写桌宠/GIF/LLM/足迹/3D；popup 只做调试数值，不做视觉设计。

---

## 2. 两人工作范围

### 2.1 成员 A：地基、注入、调试面板

| 任务 | 负责文件 | 产出与完成信号 | 主验 |
|---|---|---|---|
| T1-1 构建体系 | `package.json`、`package-lock.json`、`tsconfig.json`、`vite.content.config.ts`、`vite.dashboard.config.ts`、`manifest.json` | T1-1 的五条脚本（`build:content`、`build:dashboard`、`build`、`typecheck`、`test`）加 `dev` 均可用；`npm run build` 一次成功，`dist/` 可被 Chrome 加载 | — |
| T1-2 注入框架 | `src/content/host.ts` | `#zhpet-host` 挂在 `document.documentElement`；`:host{all:initial}` 后显式设字体与颜色；注入前后 `document.body` computed style 零变化 | 1-6 |
| T1-3 幂等挂载 | `src/content/index.ts` | `getElementById('zhpet-host')` 守卫；站内跳转 5 次后宿主数恒为 1 | 1-1 |
| T1-4 SPA 生命周期 | `src/content/index.ts` | `webNavigation.onHistoryStateUpdated` 为主 + 200ms 轮询兜底；不覆写 `history.pushState`；每实例一个 `AbortController`，卸载时监听器/定时器/消息监听全部解绑 | 1-1、1-7 |
| T1-7 调试面板 | `src/popup/index.html`、`src/popup/main.ts`、`src/popup/style.css` | 展示 title / 总字数 / 进度 / 速率 / 段落数；滚动时数值实时变化；非适用页显示“当前页不适用”及原因 | 1-7 |

**A 的边界**：MUST NOT 写 `selectors.ts`、`reader.ts` 的切段/进度算法；MUST NOT 改 `src/shared/types.ts` 与 `docs/contracts.md`（只 review）；MUST NOT 引入 React/Three.js 到 content 链。dashboard 链在 P1 只建 config + 空入口占位，不写业务。

### 2.2 成员 B：正文解析、进度、契约

| 任务 | 负责文件 | 产出与完成信号 | 主验 |
|---|---|---|---|
| T1-8 契约（B 起草，A 会签） | `docs/contracts.md`、`src/shared/types.ts` | 11:00 交正文数据类型 v0.1；24:00 前三份契约 v1.0：正文数据结构、引子 JSON Schema、storage key 命名 | — |
| T1-5 正文解析 | `src/content/selectors.ts`、`src/content/reader.ts` | 全部选择器只出现在 `selectors.ts`；候选链 + `?? document.body` + try/catch；导出纯函数 `shouldInject(url)` 与正文下限判定；三篇长文各切出 ≥8 段；短文（有效段落 <3 或 <800 字）不注入 | 1-2、1-3、1-8、1-9 |
| T1-6 进度采集 | `src/content/reader.ts`、`src/shared/types.ts`（仅类型） | 段落级 IntersectionObserver + 滚动比例加权；顶部 0%、底部 100%、全程单调非减；15s 窗口字符/秒；异常节奏（极快/停滞/回看） | 1-4、1-5 |
| 单测 | `src/**/*.test.ts` 或 `tests/**`（B 定，A 的 vitest 配置需匹配） | 纯函数（切段判定、进度、速率、`shouldInject`）覆盖率 >90%；每个 bug 先有复现用例 | — |

**B 的边界**：MUST NOT 改 `package.json`、`tsconfig.json`、两个 vite config、`manifest.json`、`src/content/index.ts`、`host.ts`、`src/popup/`；MUST NOT 在业务代码里写裸选择器；MUST NOT 把 DOM、随机数、时间依赖混进纯函数。

### 2.3 明确不分工、必须一起做的事

- 11:00 与 24:00 两次契约会签：B 讲字段与不变量，A 讲 popup/注入侧怎么消费，双方在 `docs/contracts.md` 末尾签“已确认”。
- 18:00 合并窗口：A 先合 B 的分支，再合自己的分支；两人同时在场，冲突当场由文件所有者改。
- 20:00 后验收：一人执行、另一人复核；L0 失败必须两人都知情，禁止单方面宣布通过。

---

## 3. 接口契约（11:00 必须先落这一版）

### 3.1 正文与状态

`src/shared/types.ts`（B 写，A 只读）：

```ts
export interface Paragraph {
  idx: number;
  text: string;
  chars: number;
  top: number; // 文档坐标，解析时算一次，ResizeObserver 时刷新
}

export type IneligibleReason = 'unsupported' | 'short' | 'no-content';

export interface ReaderSnapshot {
  url: string;
  title: string;
  paragraphCount: number;
  totalChars: number;
  progress: number;      // 0..1
  charsPerSec: number;   // 15s 滑动窗口
  anomaly: 'fast' | 'slow' | 'revisit' | null;
  eligible: boolean;
  reason?: IneligibleReason;
}
```

`src/content/reader.ts`（B 写）导出：

```ts
export interface ReaderHandle {
  getSnapshot(): ReaderSnapshot;
  destroy(): void; // 幂等：断开 observer、移除监听、清定时器
}

export function createReader(opts: {
  doc: Document;
  signal: AbortSignal;          // 由 A 的页面实例创建并统一 abort
  onUpdate?: (s: ReaderSnapshot) => void;
}): ReaderHandle;
```

不变量：

- `getSnapshot()` 返回纯 JSON 可序列化对象，不含 DOM 节点、函数、循环引用。
- `destroy()` 后不得再触发 `onUpdate`；重复调用不报错。
- A 在 SPA 切换时先 `destroy()` 旧 handle，再创建新实例；B 不得自行监听 `popstate`/`pushState`，避免双份生命周期。

### 3.2 content ↔ popup 消息

- 请求：`{ type: 'zhpet:get-state' }`
- 响应：`{ ok: true, snapshot: ReaderSnapshot }`；非注入页/未就绪：`{ ok: false, reason: IneligibleReason | 'not-ready' }`
- A 在 `index.ts` 注册唯一消息监听，随页面实例卸载而移除；popup 打开期间每 250ms 轮询一次，关闭即停。
- 通道只传快照，不共享可变状态；popup MUST NOT 直接读 content 的模块变量。

### 3.3 三份契约的落点

| 契约 | 位置 | 负责人 | 定稿时间 |
|---|---|---|---|
| 正文数据结构 | `src/shared/types.ts` + `docs/contracts.md` §1 | B 起草，A 会签 | 11:00 v0.1；24:00 v1.0 |
| 引子 JSON Schema | `docs/contracts.md` §2（P3 再落 `src/shared/schema.ts`） | B 起草，A 会签 | 24:00 |
| storage key 命名 | `docs/contracts.md` §3 | B 起草，A 会签 | 24:00 |

storage key 至少覆盖：`footprints:YYYY-MM-DD`、`settings`（演示模式/开关/告知卡已读）、`sessionId`、`hookCache:<contentIdHash>:<floor(p*10)>`。P1 只定名，不实现写入。

`src/shared/types.ts` 是 P1 相对 `AGENTS.md` §4 目录表新增的唯一目录项；P1 落地时 MUST 同步补进该目录表（修改 AGENTS.md 会在对话中单独说明改哪条、为什么）。

---

## 4. 时间表与合并/验收节点（2026-11-30）

> 前提：09:00 时 P0 已全绿、A3/A4 已批。未满足则整体顺延，MUST NOT 压缩验收时间。

| 时间 | 节点 | A | B | 通过标准 |
|---|---|---|---|---|
| 09:00–09:15 | 开工对齐 | 申请 A3/A4；确认基线 commit | 确认三篇验收长文、短文样本 | 门禁表四项有结论 |
| 09:15–10:15 | **M0a 工具链可用** | 最小 `package.json` + `tsconfig` + vitest + `npm test` 可跑 | 等工具链；同时起草契约 | B 能跑 `npm test` 与 `tsc --noEmit` |
| 10:15–11:00 | 骨架 / 契约 v0.1 | 两个 vite config、`manifest.json`、空宿主、`dist/` 可加载 | 交 `types.ts` + `contracts.md` §1 | `npm run build` 成功；契约字段双方无异议 |
| **11:00** | **M0b 骨架合流** | A 执行两次合并：先 `feat/p1-skeleton`，再 `feat/p1-contract`；记录基线 hash | B 在场 review；从新 `main` 开分支 | build/typecheck/test 全绿；`dist/` 装入 Chrome 无红错 |
| 11:00–17:30 | 并行开发 | T1-2/3/4/7 | T1-5/6 + 单测 | 各自完成信号成立，自测记录进 `docs/evidence/P1/<成员>/` |
| 17:30–18:00 | **M1 预合并** | review B 分支；自查 A 分支 | review A 分支；自查 B 分支 | 双方 list 出未过项，能当场修的先修 |
| **18:00** | **M1 功能合流** | 先合 `feat/p1-reader`，再 rebase `feat/p1-injection` 合入 | 在场解冲突（仅 B 的文件由 B 改） | `npm run build` + `typecheck` + `test` 全绿；popup 能读到真实快照 |
| 18:00–20:00 | 联调 | 修注入/消息/popup 侧问题 | 修解析/进度侧问题 | 三篇长文 + 一篇短文手动走查通过 |
| **20:00** | **M2 冻结** | 记录 `P1-FREEZE` hash；宣布停止功能提交 | 同左 | `main` 干净；只允许后续 `fix:` |
| 20:00–21:30 | **验收第一轮** | 执行 1-1/1-5/1-6/1-7；准备 trace/截图 | 执行 1-2/1-3/1-4/1-8/1-9；准备日志 | 每项按第 6 节格式落原始值 |
| 21:30–23:00 | L0 修复 + 复验 | 修 A 侧；复跑受影响项 | 修 B 侧；复跑受影响项 | 1-1～1-9 中 L0 全绿；L1 进 `docs/defects.md` 并复验 |
| 23:00–23:45 | 留档 | 最后一笔修复后记录 `P1_BASE`；汇总 `docs/acceptance/P1.md`；整理证据 | 填自己负责的行；复核 A 的汇总 | 五块齐全，数字为实测，基线 hash 为最终值 |
| **24:00** | **契约冻结 + 阶段判定** | 会签三份契约 v1.0 | 会签三份契约 v1.0 | 1-1～1-9 全绿 + 留档落盘，才可进 P2 |

**合并验收的准确回答**：功能代码在 **18:00** 合流，**20:00** 冻结为验收起点，**20:00–23:00** 双人交叉验收并修复，**23:00** 记录最终 `P1_BASE`，**24:00** 出 P1 结论；不是“写完就算过”，也不是“合并即验收通过”。

---

## 5. 合并操作流程（防冲突）

### 5.1 分支

| 分支 | 所有者 | 生命周期 |
|---|---|---|
| `feat/p1-skeleton` | A | 09:15 建，11:00 合入后删除 |
| `feat/p1-contract` | B | 10:15 建，11:00 合入后删除 |
| `feat/p1-injection` | A | 11:00 从 `main` 建，18:00 合入后删除 |
| `feat/p1-reader` | B | 11:00 从 `main` 建，18:00 合入后删除 |

MUST NOT 留跨阶段长期分支；MUST NOT force push、rebase 已推送的 `main`。

### 5.2 合并顺序与责任

1. B 先 `git rebase main`，跑 `npm run build`、`typecheck`、`test`，推 `feat/p1-reader`。
2. A review B 的 diff（重点：裸选择器、`any`、监听器泄漏、纯函数边界），通过后合入 `main`。
3. A `git rebase main`，只解 `src/content/index.ts`、`src/popup/*` 的冲突；涉及 B 文件的冲突 MUST 叫 B 改。
4. A 合入 `feat/p1-injection`，跑全量检查，记录 `P1-FREEZE`；23:00 修复结束后的最后一笔提交记为最终 `P1_BASE`。
5. 每次合并前必跑：`git diff`、`git diff --cached`、`git diff --check`；`npm run build`；`npm run typecheck`；`npm test`；`grep -rE "sk-|Access Secret" dist/ src/`（0 命中）。

### 5.3 冲突裁决

- 同一文件两人都要改：先停手，由文件所有者改，另一人只提要求；MUST NOT 整份覆盖。
- 契约字段冲突：以 `docs/contracts.md` 为准；文档没写的，11:00 前补写，24:00 后走变更提问。
- 无法判断：保留现场，列出待确认项，交人类拍板；MUST NOT 自行扩大范围。

---

## 6. 验收分工与证据

### 6.1 验收项归属

| 编号 | 验收内容 | 门禁 | 执行人 | 复核人 | 证据（`docs/evidence/P1/`） |
|---|---|---|---|---|---|
| 1-1 | 跳转 5 次后 `#zhpet-host` 恒为 1 | L0 | A | B | `A/1-1-host-count.txt` + 截图 |
| 1-2 | `shouldInject`：回答页/专栏页 true，列表页 false | L0 | B | A | `B/1-2-should-inject.txt` |
| 1-3 | 3 篇长文段落数 ≥8、总字数偏差 <5% | L0 | B | A | `B/1-3-parse.txt`（三篇 URL + 两列数字） |
| 1-4 | 顶部 0%±1%、底部 100%±1%、单调非减 | L0 | B | A | `B/1-4-progress.txt`（顶/中/底三次读数） |
| 1-5 | DevTools Performance 10s 滚动：>50ms 长任务 ≤1，无强制同步布局警告 | L1 | A 录制 | **人类判定** | `A/1-5-performance.png` + trace 文件 |
| 1-6 | 注入前后 `document.body` computed style 无变化 | L0 | A | B | `A/1-6-style-diff.json` |
| 1-7 | 三类页面各停 30s：自有代码零报错、零警告 | L1 | A | **人类判定** | `A/1-7-console.png` |
| 1-8 | 移除 `RichText` class 后不崩、降级到 body、日志有提示 | L0 | B | A | `B/1-8-degrade.txt` + 截图 |
| 1-9 | <800 字短回答不注入、不报错 | L0 | B | A | `B/1-9-short.txt` + 截图 |

规则：

- 每项“实测结果”必须是命令输出、截图或读数，MUST NOT 写“应该没问题”。
- 【人工】的 1-5、1-7：执行人只准备证据并标“待人工复核”，MUST NOT 自判通过；人类未判 → P1 不算全绿，不得进 P2。
- L0 失败：当日修复；修不了按 `AGENTS.md` §9 停下提问，MUST NOT 跳过或降级。L1 失败：先写入 `docs/defects.md`（现象/影响/建议修法/时间）并继续修；按 `AGENTS.md` §3，P1 出口仍要求 1-5/1-7 全绿，24:00 仍不过则 P1 判未完成，MUST NOT 带缺陷进 P2。
- 证据目录按人分：`docs/evidence/P1/A/`、`docs/evidence/P1/B/`，避免同名覆盖；`P1.md` 里按验收编号索引。

### 6.2 三篇长文与一篇短文（09:15 前定）

- 至少 1 篇回答页、1 篇专栏页；第三篇任选，但三篇均须正文 ≥3000 字、结构正常。
- 短文用一篇 <800 字回答；另备一篇 800–1500 字边界文（可选，用于观察下限判定）。
- 记录 URL、抓取时间、段落数、总字数；P1 只做真实页面验收，离线快照不能替代（`AGENTS.md` §8）。

### 6.3 每项的统一判定命令（以 M0 实际脚本名为准）

```bash
npm run build            # 成功 + 产物尺寸
npm run typecheck        # 0 error
npm test                 # 通过数 + 纯函数覆盖率 >90%
```

`1-5` 的 trace 与 `1-7` 的控制台截图必须在真实知乎页面录制，不用本地 mock 页替代。

---

## 7. 留档与阶段出口

`docs/acceptance/P1.md` 由 A 汇总，B 填自己负责的行并复核；MUST 含五块（`AGENTS.md` §3）：

1. 阶段与日期、执行人、基线 `P1_BASE`。
2. 1-1～1-9 自检表：判定方法 / 实测结果 / 通过。
3. 实测数字：build 产物尺寸、typecheck、单测数与覆盖率、三篇段落数/字数、顶/中/底进度、长任务次数；证据路径。
4. 未做与未验证项及原因（尤其 1-5/1-7 若人类未判）。
5. 下一阶段入口条件：1-1～1-9 全绿 + 契约 v1.0 + 留档落盘。

纪律：MUST 只写真实发生的事；MUST NOT 抄 `docs/plan.md` 的结论，MUST NOT 把计划写成已验收。判定需更正时追加“修订：日期 + 原因”，不改当时实测值。

P1 出口同时满足三条才成立：

- 1-1～1-9 全绿，1-5/1-7 已有人类判定（L1 可在阶段内先记缺陷，但出口前必须复验通过，MUST NOT 带缺陷进 P2）；
- `npm run build`、`npm run typecheck`、`npm test` 通过，`dist/` 可加载；
- `docs/acceptance/P1.md` 已落盘，三份契约在 24:00 前冻结。

---

## 8. 风险与升级

| 风险 | 触发信号 | 处理 |
|---|---|---|
| P0 证据未补齐 | 09:00 前 0-1/0-2/0-7 仍缺 | 整体顺延，先补证据；MUST NOT 先写 P1 代码 |
| 依赖/提交未获批 | 09:15 无批准 | 停在上限内做契约与验收清单；MUST NOT 先装包再申请 |
| M0a 超时 | 10:15 工具链仍不可用 | B 先写纯函数与测试用例（不依赖构建），A 缩小到最小可用；11:00 仍不成 → 停下报告，不压缩验收 |
| M1 合并不进 | 18:00 build/typecheck 不过 | 回退到 M0 基线，保留各自分支；只修 L0，不新增功能 |
| 1-3 切段不足 | 三篇中任一篇 <8 段 | B 先查选择器是否按候选链降级；若页面结构确不支持，记录并提问，MUST NOT 换文章凑数 |
| 1-5/1-7 无人类判定 | 23:00 仍“待人工复核” | P1 判未完成，P2 不启动；把证据与待判项写进 `P1.md` |
| 契约变更 | 24:00 后要改字段 | 按 `docs/plan.md` §0.8.4 提问；只允许新增可选字段，破坏性变更需批准 |

时间触发器：每日 24:00 阶段未完成，按 `docs/plan.md` §0.8.3 停 L2、提“保 L0/L1 转缺陷清单”提案；MUST NOT 自行延期或砍验收项。

---

## 9. 待确认项（开工前回复）

1. **两人是谁**：本文用“成员 A / 成员 B”指代；请确认对应人员或 agent 名称，便于分支与证据目录命名。
2. **验收项数量口径**：`docs/plan.md` §5 列到 **1-9（正文下限）**，`AGENTS.md` §3 的阶段表原先写“1-1～1-8”，已于 2026-11-30 修正为 **1-1～1-9**；本文按 1-1～1-9 执行。
3. **A3/A4 授权**：是否批准 P1 所需的依赖安装、`feat/p1-*` 分支、commit 与合回 `main`；push 是否包含在本阶段授权内。
4. **【人工】验收人**：1-5、1-7 由谁最终判定；若暂无人，P1 只能做到“待人工复核”，不能宣布阶段通过。

---

## 附：P1 完成定义速查

- [ ] `npm run build` 成功，`dist/` 可加载，content 产物 <150KB（不含 GIF）
- [ ] `npm run typecheck` 零错误；`npm test` 通过，纯函数覆盖率 >90%
- [ ] 1-1～1-9 全绿，证据在 `docs/evidence/P1/`
- [ ] `selectors.ts` 是唯一出现 CSS 选择器字面量的文件
- [ ] 所有监听器可被统一 `AbortController` 取消，SPA 切换无泄漏
- [ ] `docs/contracts.md` 三份契约 v1.0，24:00 前双方会签
- [ ] `docs/acceptance/P1.md` 五块齐全，未验证项如实列出
- [ ] `main` 无长期分支，合并窗口与提交信息符合 `AGENTS.md` §2
