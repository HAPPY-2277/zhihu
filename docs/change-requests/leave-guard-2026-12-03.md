# 读者离开守护：切走时弹小窗挽留（2026-12-03）

> 性质：**用户当轮指令引入的增量需求**，不在 `docs/plan.md` 原阶段表内。
> 冲突裁决按 `plan.md`「读取约定」：用户当轮明确指令 > §0.6 实施边界 > `AGENTS.md` > 其余章节。
> 分支：`feat/pet-interaction`（沿用当轮分支，未新开、未推送）。
>
> **2026-12-03 第二版（用户补充指令）**：点链接要离开时改成「先按住、人还在文章页、确认后才跳」。见 §7。

## 1. 需求原文（用户指令）

> 针对核心的读者 hook 功能：当我作为读者时，我在点击浏览器的其他窗口时，你能弹出一个小型窗口，友情提示读者确定要离开吗？然后设计按键：「返回文章」，「忍痛离开」，并且在窗口上附上文章接下来很吸引人的句子。

拆成四条可验收的行为：

1. 读者点到别的窗口 / 切到别的标签页 → 约 1 秒内弹一个**独立小窗**（不是页面内浮层：切走时页面看不见）。
2. 小窗问「确定要离开吗？」。
3. 两个按钮：「返回文章」（把读者送回原文）、「忍痛离开」（放人走，本篇不再拦）。
4. 小窗上挂一句**原文里接下来那句**，要够勾人。

## 2. 技术选型与理由

| 方案 | 结论 | 理由 |
|---|---|---|
| 页面内浮层 | ✗ | 读者已经切走，浮层在自己的标签页里，谁也看不见 |
| `chrome.notifications` 系统通知 | ✗ | 不是「小窗」，两行字放不下 40 字原句，按钮样式不可控 |
| `chrome.windows.create({type:'popup'})` + 扩展页 | ✓ | 真窗口、可指定 400×348、可抢焦点、可按文章窗口定位、可自绘两个按钮 |

链路：

```
content（blur / visibilitychange，0.9s 判定）
  └─ zhpet:guard-open { teaser, title }
       └─ background/guard.ts：查重 → chrome.windows.create 400×348，贴在文章窗口上方居中
            └─ guard/index.html：原句 + 两个按钮
                 ├─ 返回文章 → tabs.update(active) + windows.update(focused) → 通知 content → 关窗
                 ├─ 忍痛离开 → 通知 content（本篇不再拦）→ 关窗
                 ├─ 20s 到点 / 读者自己点回文章 → 安静关窗（不算表态）
                 └─ 回到文章后，桌宠挥手 + 气泡「这就对了，接着看」
```

## 3. 与产品红线的处理

| 红线 | 冲突点 | 处理 |
|---|---|---|
| R01 锚定原文、不剧透 | 小窗要挂「接下来的句子」 | 句子**逐字取自原文**（`shared/teaser.ts`，不改写不概括）；只从 `[p, p+18%]` 取；排除「所以/因此/总之/结论/综上/可见/说到底」句；末两段整段不取；单句 12–48 字。挑不出就不弹。 |
| R02 单篇 ≤2 次、可一键关闭 | 这是主动打断 | 单篇最多 2 次、两次之间 90s 冷却、面板一键关（`settings.leaveGuard`）；点「忍痛离开」后本篇不再拦（`decideGuard` 的 `gave-up` 优先于一切）。 |
| R03 每态由真实阅读驱动 | 小窗不是状态 | 不改六态机；返回后只播 `wave` 表演层动作 + 临时气泡。 |
| R04 只吃自身区域事件 | 新监听 | blur / visibilitychange 是页面级只读信号，不拦事件、不覆盖任何交互。 |
| R06 演示标注 | 面板「试一下」 | 只在调试面板出现，且面板本身已是验收工具；正常读者路径不出现。 |
| E11 background 无状态 | 要防叠第二扇窗 | 唯一记录 `chrome.storage.session.guardOpenWindow`（SW 会被回收，内存记不住 id）；判定、计数、冷却全在 content。 |
| §0.7 出站白名单 | — | 小窗是扩展自己的页面，**不出站、不联网**；只把一句原文与标题传给 background 开窗，全量正文不出页面。 |

## 4. 落点

| 文件 | 改动 |
|---|---|
| `src/shared/teaser.ts` | 新增：切句（含右引号回补）、结论句过滤、张力打分、`pickTeaser` |
| `src/content/leave-guard.ts` | 新增：`decideGuard` 限流判定（2 次 / 90s / 进度 5%–95% / 已表态离开）、`isGuardOpenResponse` |
| `src/content/leave-watch.ts` | 新增：blur + visibilitychange → 0.9s 延时判定；一次离开只回调一次；abort 即撤 |
| `src/content/index.ts` | 接线：`openGuard` / `maybeShowGuard` / `forceGuard`；面板静默期 4s（看面板失焦不算离开）；返回/离开回执 |
| `src/background/guard.ts` | 新增：查重、定位、`chrome.windows.create`、窗口关闭清理 |
| `src/background/index.ts` | 路由 `zhpet:guard-open`；消息入参按 `unknown` 逐字段收窄 |
| `src/guard/*` | 新增：400×348 小窗页（HTML/CSS/TS），回车=返回、Esc=离开、20s 自动收起、读者点回文章自动关 |
| `src/shared/messages.ts` | 四条消息 + 三个响应类型；`GetStateResponse.guard` |
| `src/shared/types.ts` / `src/content/settings.ts` | `Settings.leaveGuard?: boolean`（缺省 true） |
| `src/popup/*` | 「离开守护」板块：试一下 / 开关；快照行显示「n / 2」或「已表态离开」 |
| `vite.dashboard.config.ts` | 新增 `guard` HTML 入口 |
| `tests/shared/teaser.test.ts` | 14 例：切句、结论过滤、长度、逐字来源、确定性、越界进度 |
| `tests/content/leave-guard.test.ts` | 10 例：首次/进度区间/两次上限/冷却/已离开优先/响应校验 |
| `tests/content/leave-watch.test.ts` | 5 例：失焦到点、回来看取消、切标签页、abort |

## 5. 验证（2026-12-03）

| 项 | 命令 / 方法 | 结果 |
|---|---|---|
| 类型 | `npm run typecheck` | 0 error |
| 单测 | `npm test` | 17 文件 / 221 例全通过（新增 29 例） |
| 覆盖率 | `npm run test:coverage` | 总行 98.31%、分支 87.23%；`teaser.ts` 100% 行、`leave-guard.ts` 100%、`leave-watch.ts` 100% 行 |
| 构建 | `npm run build` | 成功；`dist/content.js` 见下，上限 150 KB；新增 `dist/guard/index.html` + 4.0 KB 资源 |
| 真窗口开窗 | `Extensions.loadUnpacked` + SW 内 `chrome.windows.create` | 返回 `{width:400, height:348, focused:true}`，内容区实测 382×301 |
| 真窗口渲染 | 同上，进守护页读数 + 截图 `docs/evidence/leave-guard/guard-window-520x400.png` | GIF 已加载（`naturalWidth>0`）、标题/原句/两个按钮齐全、`scrollHeight == innerHeight`（无溢出） |
| 返回文章 | 点 `#back`（tab 用不存在的 999 走 catch 分支） | 窗口被关掉，无残留 target |
| 忍痛离开 | 点 `#leave` | 窗口被关掉，无残留 target |
| 三行原句版式 | 58 字原句（超过正常上限 48 字，属压力用例），截图 `docs/evidence/leave-guard/guard-window-long-teaser.png` | 内容区 382×301 下三行完整、倒计时不被裁 |
| 调试面板 | 真扩展页 430 宽整页截图 `docs/evidence/leave-guard/popup-panel.png` | 新板块两按钮并排、文字完整、开关 `aria-pressed` 正确 |
| 真机知乎页 | **未执行** | 本机对 `zhuanlan.zhihu.com` 返回 403（headless 与 curl 均被拦），无法走「真实页面 → 切窗口 → 小窗」全链路 |

产物尺寸（`npm run build`）：

```
dist/content.js    47.97 kB (gzip 18.06 kB)   ← 上限 150 KB
dist/background.js  3.71 kB (gzip 1.65 kB)
dist/guard/index.html 1.28 kB、guard JS 1.96 kB (gzip 1.11 kB)、guard CSS 2.23 kB (gzip 1.09 kB)
```

> 修订：2026-12-03 第二版构建（加链接拦截后）：`content.js` 45.87 kB（gzip 17.73 kB）、`background.js` 4.15 kB（gzip 1.79 kB）、guard JS 2.35 kB（gzip 1.29 kB）。上表首版数字保留作对照。

## 6. 未做与已知风险

1. **真机全链路未验**：content 的 blur 判定 → 后台开窗 → 小窗回焦这一条链只在真扩展里分段验过（开窗、渲染、按钮关窗），没在知乎长文页跑过完整流程；`plan.md` 的 3-x 验收项不因此转绿。
2. **Windows 前台锁**：读者点的是别的应用窗口时，Chrome 抢前台可能被系统拦下，新窗会退化成任务栏闪烁。代码里已补 `drawAttention`，实际表现需真机确认；如果被拦，退路是把小窗换成 `chrome.notifications`（按钮仍在，但放不下一整句原话）。
3. **限流是「每个页面实例」**：SPA 内切换回答会重建实例，计数随之重置（换文章本就该重置）；同浏览器多个标签页各算各的。
4. **面板静默期 4s**：打开调试面板后 4 秒内的离开不弹窗，避免把自己的面板当成「走了」；副作用是这 4 秒里真切走也不弹。
5. **未提交**：按 `AGENTS.md` §9 A4，commit/push 需用户授权。

## 7. 第二版：按住跳转，确认后才放行（2026-12-03 补充指令）

### 7.1 需求原文

> 补充一点，当用户想要点击其他页面时，我想要实现的效果是：先弹小窗，用户此时依旧停留在知乎文章页面，等用户点击确认退出时，此时再跳到刚刚那个用户想要前往的页面。

第一版是「人走了再提醒」（blur / 切标签页），做不到「还停在文章页」。第二版改成**拦截跳转意图**：读者点的是文章里的链接时，先把这次跳转按在文章页，小窗问完再决定去不去。

### 7.2 判定：哪种点击算「要离开」

`src/shared/leave-target.ts`（纯函数，可单测）：

| 情况 | 处理 |
|---|---|
| 外站链接、同站另一个回答/专栏 | 按住，目标 = 该地址 |
| `target=_blank` | 按住，确认后**开新标签页**（不覆盖文章页） |
| 同页锚点（`#comments`）、只改 hash、指向自己 | 不拦 |
| `mailto:` / `tel:` / `javascript:` / `chrome:` | 不拦 |
| 带 `download` 属性 | 不拦（下载不是「去看下一页」） |
| 地址超 2048 字符、非法 URL | 不拦 |
| Ctrl / Cmd / Shift / Alt + 点击、中键 | 不拦（开新标签是明确意图） |
| 桌宠宿主内部的点击 | 不拦 |

拦截点：`window` 的**捕获阶段** + `preventDefault()` + `stopImmediatePropagation()`。挂 window 而不是 document，是因为知乎自己的路由也在 document 上听点击——只 preventDefault 拦不住它，它照样 `pushState`；window 是捕获链最早的一站，在这里截住，页面自己的监听才轮不到。

### 7.3 流程

```
读者点文章里的链接
  └─ window 捕获：parseLeaveTarget 认得目标 → 同步判定（开关 / 进度 5–95% / 单篇 2 次 / 90s 冷却 / 能挑出原句）
       ├─ 不按住 → 正常跳转（作者的 2 次用完、或读到结尾、或挑不出原句，一律放行）
       └─ 按住 → preventDefault + stopImmediatePropagation → 人还留在文章页
            └─ 开小窗，带 go=<目标地址>&newTab=<0|1>
                 ├─ 忍痛离开 → 先把状态回执给 content，再 tabs.update 当前标签到目标 / tabs.create 开新标签
                 ├─ 返回文章 → 只关窗，这次点击作废，读者停在原处、滚动位置不变
                 └─ 20s 到点 / 读者点回文章 → 关窗，同样作废
```

失败兜底：小窗开不出来（后台没响应）→ 立刻 `releaseTarget` 把读者送到原目标，不吞点击；小窗已经开着一扇（busy）→ 不放行也不跳转，读者正在被问。

### 7.4 新增/改动落点

| 文件 | 改动 |
|---|---|
| `src/shared/leave-target.ts` | 新增：`parseLeaveTarget` 纯判定（协议、同页、下载、长度、newTab） |
| `src/content/leave-intent.ts` | 新增：window 捕获阶段拦 `a[href]`，鸭子类型取事件路径，跳过桌宠宿主 |
| `src/content/index.ts` | `shouldHoldFor`（同步判定 + 先确认能挑出原句）/ `holdAndAsk` / `releaseTarget`；开关改为启动读一次 + `storage.onChanged` 跟随 |
| `src/shared/messages.ts` | `GuardOpenRequest.target?: {url, newTab}`；`DebugGuardResponse` 增 `busy` |
| `src/background/guard.ts`、`index.ts` | 目标地址二次校验（只认 http/https、≤2048），随 query 带给小窗 |
| `src/guard/main.ts` | 读 `go` / `newTab`；「忍痛离开」按目标跳转（当前标签或新标签），按钮 title/aria 标出目的地 |
| `tests/shared/leave-target.test.ts` | 11 例：外链 / 相对路径 / 同页锚点 / 自身 / 下载 / 非网页协议 / 超长 / 非法基准地址 |
| `tests/content/leave-intent.test.ts` | 9 例：按住与放行、修饰键、中键、同页、桌宠宿主、已处理点击、非链接、_blank |

### 7.5 验证（2026-12-03 第二版）

| 项 | 方法 | 结果 |
|---|---|---|
| 类型 | `npm run typecheck` | 0 error |
| 单测 | `npm test` | 19 文件 / 241 例全通过（第二版新增 20 例） |
| 覆盖率 | `npm run test:coverage` | 总行 98.28%；`leave-target.ts` 100%、`leave-intent.ts` 95.65% 行 |
| 构建 | `npm run build` | 成功；`content.js` 45.87 kB（gzip 17.73，上限 150）、`background.js` 4.15 kB、guard JS 2.35 kB |
| 真扩展：确认后跳当前标签 | 本地起 `a.html`，小窗带 `go=b.html`，点「忍痛离开」 | 标签页实际 URL 变为 `http://127.0.0.1:8392/b.html` |
| 真扩展：返回文章 | 同一标签，小窗带 `go=c.html`，点「返回文章」 | 标签页仍是 `a.html`，未跳转 |
| 真扩展：新标签 | `go=d.html&newTab=1`，点「忍痛离开」 | 标签页数 2→3，新标签 URL 为 `d.html`，文章页未被覆盖 |
| 真机知乎页 | **未执行** | 本机访问知乎返回 403，无法验证「真实点击被按住」这一步；见 §6 |

### 7.6 第二版的已知边界

1. **切标签页 / 点别的窗口仍然拦不住**：浏览器不允许扩展阻止标签页切换，所以那条路径仍是「切走之后弹窗」（第一版语义）。若要做成「切走也拉回来」，需要在后台监听 `tabs.onActivated`、把文章标签页拉回前台并记住目标标签——属于另一套「标签页看守」，会明显更激进。
    > 决定（2026-12-03 21:29，用户）：**切标签页先不拦，保持现状**。不做标签页看守；要离开时仍由链接拦截那条路径负责「先按住」。
2. **知乎若在更早阶段（`mousedown` / 自定义 pointer 手势）就跳转**，本次拦截只覆盖 `click`，会漏。真机验证时要专门点一次站内链接确认。
3. **按住的这一次点击不会触发页面里其他处理**（埋点、展开、收藏等）：只对真正会离开的链接生效，同页锚点与已在页面处理过的点击都已排除。
4. 「返回文章」后浏览器后退栈里不会有这次点击（本来就没跳），符合预期。

## 8. 第三版：切走不弹的排查与修复（2026-12-03 21:50）

**现象**：真机知乎页点「试一下离开守护」能弹；切到新开的百度标签页，什么都不弹。

**定性**：弹窗链路（开窗 / 渲染 / 按钮）正常，问题在触发判定——而且是被「静默跳过」的，所以看不到任何反应。

| # | 原因 | 修复 |
|---|---|---|
| 1 | 调试开窗与自动开窗共用 `openGuard`，成功就 `guardShown++` + 记 `lastShownAt`。点完「试一下」再切走，判定命中 90s 冷却（`cooling`），一声不响 | `openGuard` 增 `countQuota` 选项，调试路径传 `false`：不计数、不进冷却 |
| 2 | 为挡住「调试面板自己导致的失焦」，原来用 4s 硬静默期，把「关掉面板立刻切走」也一起挡了 | 改成精确识别：`leave-watch` 增 `shouldArm`，只有失焦时面板**仍在轮询（700ms 内）**才跳过判定 |
| 3 | 小窗被右上角 X 关掉没有回执，`guardOpen` 长期为 true，之后每次判 `busy`，等于永久失效 | 记录 `guardOpenAt`，超过 40s（小窗 20s 自动收）判定回执丢失，自动复位 |
| 4 | 窗口没抢到焦点时，`checkReturned` 会以为「人回来了」并在 2.6s 后自关（Windows 前台锁下表现就是「没看到窗」） | 只有本窗真的聚焦过（`wasFocused`）才允许这条自动关闭；未聚焦时 0.7s 再要一次前台 |
| 5 | 引子句门槛偏紧（≤48 字、只看 18%、最少 2 段），短文章容易一直 `no-teaser` → 链接点击直接放行 | 上限 48→56 字、窗口 18%→22%、至少看 4 段 |

**新增可观测性**（这轮最值钱的部分）：每次判定都写入

- 面板「离开守护 → 上次判定」一行（中文原因，含「未上报＝内容脚本还是旧版」提示）；
- 页面 Console 过滤 `zhpet-guard`；
- 宿主 `data-guard-reason`。

原因取值：`shown / off / busy / hook / no-reader / gave-up / capped / cooling / progress / no-teaser / send-failed / create-failed`。

**验证**：`npm run typecheck` 0 error；`npm test` 19 文件 242 例；`npm run build` 成功（`content.js` 46.31 kB / gzip 17.94）；真扩展「确认后跳转」三场景回归通过；**真机知乎页切标签页可正常弹出（用户确认）**。

## 9. 第四版：版式改为知乎弹窗风格、居中并放大（2026-12-03 22:00）

**需求**：弹窗做成和知乎弹窗一致的风格；初始位置在屏幕正中；窗口大一点、显眼一点。

### 9.1 视觉

| 项 | 之前（暖色卡） | 现在（知乎 modal） |
|---|---|---|
| 底色 | 米黄渐变 `#fff8ef → #ffeedd` | 纯白 `#fff` |
| 字体 | 幼圆 / 圆体 | 知乎同款系统栈（`-apple-system` / `PingFang SC` / `微软雅黑`） |
| 结构 | 图标 + 标题 + 虚线引用框 + 并排按钮 | 头部标题 + 右上 ×｜正文（图标 + 灰底引用块）｜底部左倒计时 + 右按钮，头脚各一条 1px `#ebebeb` 分隔线 |
| 主按钮 | 橙色渐变 + 底部投影 | 知乎蓝 `#056de8`，hover `#0456b8`，3px 圆角 |
| 次按钮 | 描边幽灵按钮 | 白底 1px `#d3d3d3`（知乎次级按钮） |
| 引用块 | 虚线描边 + 米白 | `#f6f6f6` 灰底、4px 圆角，与知乎正文引用段一致 |
| 关闭 | 无 | 右上 `×`（等同「返回文章」） |

尺寸：**400×348 → 520×400**（可视面积约 1.6 倍），落点：屏幕工作区正中。

### 9.2 居中怎么算

background 看不到屏幕尺寸，所以由 content 把 `window.screen` 的可用区域带上去：

```
content: screenHint() = { left: availLeft, top: availTop, width: availWidth, height: availHeight }
  → background: centerOnScreen(hint, 520, 400) = { left: hint.left + (w-520)/2, top: hint.top + (h-400)/2 }
```

- `availLeft/availTop` 是 Chrome 的实现扩展（副屏可能为负），读不到退回 0；`availWidth/availHeight` 用的是工作区，会避开任务栏。
- 没有屏幕提示时退回「贴文章窗口横向居中、离顶 72px」。
- 兜底：Chrome 要求窗口至少 50% 落在可见屏幕内，坐标算歪时 `windows.create` 会直接抛错。现在捕获后**退回默认落点重建**，不会因为「想居中」把窗丢掉（实测触发了这条：`Invalid value for bounds`）。

### 9.3 细节

- 引号：原句本身已带 `「」`/`“”` 时不再套一层，避免 `「…。」」` 这种双层括号。
- 焦点：开窗不再聚焦主按钮（蓝底上压一圈焦点环很扎眼），改为聚焦整张卡片；回车 / Esc 仍由 window 监听处理。
- 关闭 `×` = 返回文章：关窗即留在原文，同时给 content 回执让桌宠挥手。

### 9.4 验证

| 项 | 方法 | 结果 |
|---|---|---|
| 真窗口尺寸/位置 | `Extensions.loadUnpacked` + SW 内 `chrome.windows.create({width:520,height:400,left:100,top:80})` | 回读 `left:100, top:80, width:520, height:400`（位置参数被采纳，内容区 502×353） |
| 居中算式 | 单测 `tests/background/guard-center.test.ts` | 1920×1040 → `(700,320)`；负坐标副屏 → `(-1220,320)`；窗口比屏宽 → 贴左上 |
| 屏幕提示校验 | 同上 | 缺字段 / 非数字 / 非对象 / 宽高非正 / 超 20000 一律不认 |
| 版式 | 真扩展窗口截图（`guard-window-520x400.png`、`guard-window-long-teaser.png`） | 头部/正文/底部三段对齐，引用块 3–4 行不裁切，无焦点环，无双层引号 |
| 回归 | typecheck / `npm test` / `npm run build` | 0 error；20 文件 248 例；content 46.45 kB、background 4.99 kB |
| 真机 | 知乎页切标签页 | 待用户复验（本轮只改视觉与落点，未动触发链路） |
