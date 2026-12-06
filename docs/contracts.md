# P1 接口契约

- 依据：`docs/plan.md` §2.1、§2.3、§2.4、§0.6.3、§1.3；`AGENTS.md` §5「契约先行」、§7 E01/E05/E10；`docs/p1-division.md` §3
- 起草：成员 B｜会签：成员 A
- 文档性质：**契约**，不是实现说明。模块之间只通过本文件的类型与 key 通信，MUST NOT 共享可变状态（`AGENTS.md` §5）。

| 契约 | 本版 | 落点 | 定稿 |
|---|---|---|---|
| §1 正文数据结构 | **v0.1**（联调可用） | `src/shared/types.ts` + 本文 §1 | 24:00 v1.0 |
| §2 引子 JSON Schema | **v0.1 草案** | 本文 §2（P3 再落 `src/shared/schema.ts`） | 24:00 v1.0 |
| §3 storage key 命名 | **v0.1 草案**（只定名，不实现写入） | 本文 §3 | 24:00 v1.0 |

v0.1 的用途：11:00 骨架合流后，A 按 §1.4 写 popup/消息侧，B 按 §1.1～§1.3 写 reader，两边能直接对上。24:00 前允许新增**可选**字段；删除字段、改字段含义、改 key 结构属破坏性变更，MUST 先提问（`docs/plan.md` §0.8.4）。

## 0. 通用约定

- **序列化**：跨模块 / 跨进程（content ↔ popup）只传纯 JSON 可序列化对象：不含 DOM 节点、函数、`undefined` 字段、循环引用。
- **单位**：`progress` ∈ [0,1]；`charsPerSec` 为字符/秒；`top` 为文档坐标 px（与 `scrollY` 同一坐标系，不含当前滚动偏移）；`dwellMs` / `*Ts` 为毫秒时间戳。
- **字数口径**：统一用 `text.length`（UTF-16 码元），与 `Paragraph.chars` 求和一致；MUST NOT 混用“去标点字数”。
- **进度桶**：`bucket = floor(p * 10)`，取值 0～10；`p = 1` 时为 10。
- **命名**：TS 字段驼峰；storage key 小写、冒号分段、不带空格。
- **类型纪律**：`src/shared/types.ts` 只允许类型声明（`type` / `interface`），MUST NOT 出现 `const` / `function` / `class` / `enum`。原因：三条构建链都引用它，任何运行时值都会被拖进 content 包。

## 1. 正文数据结构（v0.1）

### 1.1 类型清单

`Paragraph`

| 字段 | 类型 | 说明 |
|---|---|---|
| `idx` | `number` | 段落序号，0 起，切段后连续 |
| `text` | `string` | 段落纯文本，已 `trim`、折叠连续空白 |
| `chars` | `number` | `text.length` |
| `top` | `number` | 文档坐标 `top`（px）；解析时算一次，`ResizeObserver` 触发时刷新（E01 禁止滚动回调里读 `offsetTop`） |

`IneligibleReason = 'unsupported' | 'short' | 'no-content'`

| 值 | 含义 |
|---|---|
| `unsupported` | URL 不在白名单（`shouldInject(url) === false`） |
| `short` | 正文下限不达标（有效段落 <3 或总字数 <800） |
| `no-content` | 白名单内但切段失败（候选链全落空，含降级到 `document.body` 后仍无有效段落） |

`ReaderSnapshot`

| 字段 | 类型 | 说明 |
|---|---|---|
| `url` | `string` | 当前页面 URL（`location.href`，不含 hash 变化语义） |
| `title` | `string` | 文章标题，`trim` 后取首个非空候选；缺失时为空串 |
| `paragraphCount` | `number` | 有效段落数（已按 §1.2 过滤） |
| `totalChars` | `number` | `Σ paragraph.chars` |
| `progress` | `number` | 0..1，单调非减，见 §1.3 |
| `charsPerSec` | `number` | 15s 滑动窗口字符/秒，保留 1 位小数 |
| `anomaly` | `'fast' \| 'slow' \| 'revisit' \| null` | 见 §1.3 |
| `eligible` | `boolean` | `false` 时 `reason` MUST 存在 |
| `reason?` | `IneligibleReason` | 仅 `eligible === false` 时出现 |

`ReaderHandle`

| 成员 | 语义 |
|---|---|
| `getSnapshot(): ReaderSnapshot` | 返回当前快照，必须是纯 JSON 对象（每次调用返回新对象，调用方 MAY 缓存） |
| `getParagraphs?(): Paragraph[]` | 返回当前正文段落的浅拷贝（调用方 MUST NOT 修改）；可选成员 |
| `destroy(): void` | 幂等：断开 observer、移除监听、清定时器；之后 MUST NOT 再触发 `onUpdate` |

> 修订：2026-12-01（T3-3）。新增可选成员 `getParagraphs()`——未读窗口切片需要原文，而段落数组不能进每 200ms 轮询的快照。新增可选成员不改变既有字段语义；reader 返回 `slice()` 拷贝，避免调用方拿到会随重解析漂移的数组。

### 1.2 切段与注入判定

- 候选链（字面量只允许出现在 `src/content/selectors.ts`）：`'article, .RichText, [class*="RichText"]'` → 取其中 `<p>` → 过滤 `chars < 20` → 产出 `Paragraph[]`。
- 全链落空时降级 `document.body`，并打一条明确日志；降级 MUST NOT 抛错、MUST NOT 影响页面。
- `shouldInject(url)` 为纯函数，白名单：
  - `^https://www\.zhihu\.com/question/\d+/answer/\d+`
  - `^https://zhuanlan\.zhihu\.com/p/\d+`
  - 问题列表页、想法页、视频页、盐选/付费页一律 `false`。
- 正文下限：**有效段落 ≥3 且 `totalChars` ≥800**，解析完成后立即判定；不达标 → `eligible:false`，A 侧不挂宿主；reader 在 3s 内重试解析（知乎正文异步渲染），期间保留实例，供 popup 说明未注入原因。

### 1.3 进度与节奏规格（供 reader 实现对齐，算法本身在 `reader.ts`）

- 段落级 `IntersectionObserver`（threshold `[0, .25, .5, .75, 1]`）给出“已读段落”集合，滚动比例给出整体位置，两者加权。
- 单调性：`progress` MUST 单调非减（回看不上调、不下降）；顶部 0%±1%，底部 100%±1%。
- `charsPerSec`：15s 滑动窗口内“新进入已读状态的字符数 / 窗口秒数”。
- 异常：`fast` = 折算 >2000 字/分；`slow` = 窗口内字符增量归零（停滞）；`revisit` = 同一段落重复进入 ≥3 次。三者为互斥单选，优先级 `revisit > fast > slow`。

### 1.4 content ↔ popup 消息

- 请求：`{ type: 'zhpet:get-state' }`
- 响应：`{ ok: true, snapshot: ReaderSnapshot, pet?: PetState }`；非注入页 / 未就绪：`{ ok: false, reason: IneligibleReason | 'not-ready' }`
- 六态点按（验收 2-1 的判定方法需要调试面板逐态触发）：请求 `{ type: 'zhpet:debug-state', state: PetState }`，响应 `{ ok: true, pet: PetState }`；未挂桌宠时 `{ ok: false, reason: 'no-pet' }`。
- 唯一消息监听注册在 `src/content/index.ts`，随页面实例卸载而移除；popup 打开期间每 250ms 轮询一次，关闭即停。
- 只传快照，不共享可变状态；popup MUST NOT 读 content 的模块变量。

> 修订：2026-12-01。`ok:true` 增加可选字段 `pet`；新增 `zhpet:debug-state` 与 `PetState`（定义在 `src/shared/types.ts`，避免 popup 为读一个状态把状态机打进包）。均为新增、可选，不改变既有字段语义。
>
> 修订：2026-12-03（离开守护）。新增 `ok:true` 可选字段 `guard: { shown: number; gaveUp: boolean }`（本页弹过几次、读者是否已点「忍痛离开」，调试面板读它验限流）。新增四条消息：`zhpet:guard-open`（content → background，`{teaser, title}`，只带一句原文与标题，正文段落不出页面；响应 `{ok:true,windowId}` 或 `{ok:false,reason:'no-tab'|'busy'|'create-failed'}`）、`zhpet:guard-returned` / `zhpet:guard-left`（守护小窗 → content，无载荷）、`zhpet:debug-guard`（popup → content，绕过单篇限流强制弹一次，响应 `{ok:true}` 或 `{ok:false,reason:'no-reader'|'no-teaser'|'send-failed'}`）。第二版补充（同一需求）：`GuardOpenRequest` 增可选字段 `target?: { url: string; newTab: boolean }`——读者点链接被按住时把目标地址带上，小窗「忍痛离开」直接按它跳转，不必再回 content 问一次；后台只接受 `http/https` 且长度 ≤2048 的地址，其余丢弃。`DebugGuardResponse.reason` 增 `'busy'`（已有一扇窗开着）。
> 修订：2026-12-07（守护小窗生成总结）。`GuardOpenRequest` 增可选字段 `summary?: string`——阅读过程中按进度桶预生成的后文总结，`content` 侧直接取缓存、不临场调模型；缺省表示没预热到，小窗退回只显示原句。`background` 只做 `sanitize(100)` 后透传进小窗 URL，不做内容判断；原句 `teaser` 的逐字要求（R01）不变，总结不替代它。

「background 无状态」的唯一例外：`chrome.storage.session` 的 `guardOpenWindow` 只记当前守护窗 id（SW 会被回收，内存记不住），业务判定与计数仍全在 content。
> 修订：2026-12-01（T3-3）。新增 `ok:true` 可选字段 `hook`（最近一次引子的 `{text, source, cached}`，不含正文与锚点）与 content → background 消息 `zhpet:hook-request`（`{endpoint, action: 'tension'|'generate'|'rewrite', payload: OutboundPayload}`，响应 `{ok:true,data}` 或 `{ok:false,reason:'bad-endpoint'|'timeout'|'http'|'network'}`）。background 只转发、不缓存。
>
> 修订：2026-12-02（P4）。新增 dashboard → background 消息 `zhpet:neighbor-request`：请求 `{endpoint, query, count?}`，响应 `{ok:true,items:NeighborItem[]}` 或 `{ok:false,reason:'bad-endpoint'|'timeout'|'http'|'network'|'empty'}`；`NeighborItem = {title,url,excerpt,votes,comments,author}`。background 转发到 `{endpoint}/neighbors`，只收知乎站内 https 链接，不缓存、不落盘。dashboard 不直接 fetch 代理，理由与 content 相同（统一超时与 endpoint 白名单口径）。

### 1.5 不变量

1. `getSnapshot()` 结果可直接 `structuredClone` / `JSON.stringify`，无循环引用。
2. `destroy()` 后不再回调；重复 `destroy()` 不抛错。
3. A 在 SPA 切换时先 `destroy()` 旧 handle 再建新实例；reader MUST NOT 自己监听 `popstate` / `pushState`（避免双份生命周期）。
4. reader 不写 storage、不发网络请求、不碰 DOM 样式。

## 2. 引子 JSON Schema（v0.1 草案）

### 2.1 设计约束

- 一篇文章一次产出三条候选，策略各一条：`suspense`（悬念预告）/ `counterintuitive`（反直觉）/ `unfinished`（未完成叙事）。
- `text` ≤42 字（气泡上限）、`title` ≤18 字；`anchor.quote` MUST 逐字出现在未读窗口 `[p, p+0.35]` 的段落里（由 `deterministic.ts` 校验，不靠 prompt）。
- `source` 标明来源，用于 UI 与文档标注演示/降级状态（`AGENTS.md` §6 R06）。
- 出站字段只允许 §0.7 白名单四项；本 Schema 里的 `model` / `promptVersion` 是**本地记录**字段，不上送。

### 2.2 Schema

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://zhihu-pet.local/schema/hook.v0.1.json",
  "title": "ZhpetHook",
  "type": "object",
  "additionalProperties": false,
  "required": ["schemaVersion", "contentId", "progressBucket", "strategy", "text", "anchor", "source", "createdAt"],
  "properties": {
    "schemaVersion": { "const": "0.1" },
    "contentId": { "type": "string", "pattern": "^[0-9a-f]{16}$", "description": "正文内容哈希：SHA-256(URL 去掉 query) 前 16 位小写 hex" },
    "progressBucket": { "type": "integer", "minimum": 0, "maximum": 10 },
    "strategy": { "enum": ["suspense", "counterintuitive", "unfinished"] },
    "text": { "type": "string", "minLength": 6, "maxLength": 42 },
    "title": { "type": "string", "minLength": 2, "maxLength": 18 },
    "anchor": {
      "type": "object",
      "additionalProperties": false,
      "required": ["paragraphIdx", "quote"],
      "properties": {
        "paragraphIdx": { "type": "integer", "minimum": 0 },
        "quote": { "type": "string", "minLength": 6, "maxLength": 60 }
      }
    },
    "source": { "enum": ["llm", "template", "fallback"] },
    "model": { "type": "string", "description": "钉版本的模型 id，本地记录" },
    "promptVersion": { "type": "string" },
    "createdAt": { "type": "integer", "minimum": 0 }
  }
}
```

### 2.3 门禁落点（P3 实现，P1 只定契约）

| 门禁 | 判定 | 不通过 |
|---|---|---|
| 锚定逐字 | `quote` 是该段 `text` 的子串 | 丢弃该条 |
| 剧透 | 命中结论/实体词表 | 丢弃该条 |
| 去重 | 同一篇三条之间 3-gram Jaccard >0.6 | 丢弃后出现的 |
| 长度 | `text` ≤42、`title` ≤18 | 降级到模板/保底版 |

### 2.4 24:00 定稿前待确认

1. `title` 是否必填（当前可选）。
2. `quote` 长度上限 60 字是否够用，是否需要按段落长度自适应。
3. 缓存命中 ≤200ms 属性能项，**不进** Schema。
4. `contentId` 哈希算法定稿（若从 16 位改长度，`hookCache` key 空间随之变化，属破坏性变更）。

## 3. storage key 命名（v0.1 草案，P1 只定名不实现）

### 3.1 规范

- 全小写、冒号分段：`<命名空间>:<标识>[:<子标识>]`；不含空格、日期用 `YYYY-MM-DD`。
- 一个逻辑集合一个 key（`footprints:YYYY-MM-DD`），MUST NOT 用单一大 key 存全量（E10）。
- 值 MUST 为纯 JSON；单 key 写入失败按超限处理，MUST NOT 假设静默丢弃。

### 3.2 key 表

| key | 值类型 | 写入时机 | 清理 |
|---|---|---|---|
| `footprints:YYYY-MM-DD` | `FootprintDay` | 5s 或满 20 条批量 flush；每 5s checkpoint、`pagehide` / 切后台强制 flush | 14 天 |
| `settings` | `Settings` | 用户改开关 / 告知卡“不再显示” / 拖动桌宠松手 | 不清理 |
| `sessionId` | `string`（UUID v4） | 首次安装生成一次 | 不清理 |
| `hookCache:<contentId>:<bucket>` | `HookCacheEntry` | 引子生成成功后写 | 14 天，随 `createdAt` 判定 |
| `demo:footprints` | `DemoPayload` | 用户点「灌入演示数据」（dashboard） | 用户点「清除演示」；不参与 14 天清理 |

`FootprintSession` 字段沿用 `docs/plan.md` §2.4：`contentId / title / section / startTs / endTs / maxProgress / dwellMs / paragraphsRead`。

`Settings` 覆盖：演示模式、桌宠开关、告知卡已读、契约版本，以及可选的桌宠位置。

> 修订：2026-12-01。`Settings` 增加可选字段 `petPosition?: { right: number; bottom: number }`（距视口右/下 px，拖动松手时写，缺省回落右下角 `{24,96}`）。属新增可选字段，向后兼容；不另开 key，遵守 E10「一个逻辑集合一个 key」。
>
> 修订：2026-12-03（离开守护）。`Settings` 再增可选字段 `leaveGuard?: boolean`（读者切走时是否弹守护小窗，缺省视为 `true`，旧配置无此字段按开启处理；面板可一键关）。
>
> 修订：2026-12-01（T3-3）。`Settings` 再增可选字段 `proxyEndpoint?: string`（自建代理基址，只放地址不放任何密钥）。缺省表示未部署 → content 走本地 mock provider，不发起网络请求；配置后走 `background/proxy.ts` 转发。`sessionId` 沿用既有 key，首次安装生成 UUID v4。
>
> 修订：2026-12-02（P4）。新增 `demo:footprints`，值为 `{kind:'zhpet-demo-footprints', seededAt, days: FootprintDay[]}`。演示数据 MUST 与真实 `footprints:*` 分开存放，MUST NOT 覆盖真实记录；dashboard 读到该 key 时必须在 UI 标「演示数据 · 非真实记录」（R06）。

### 3.3 约束

- 总占用 MUST <10485760 字节；日增 <200KB（`chrome.storage.local.getBytesInUse()` 校验）。
- 清理在扩展启动时执行，只删过期的 `footprints:*` / `hookCache:*`，MUST NOT 删 `settings`、`sessionId`。
- 正文与段落数组 MUST NOT 落盘（X14）：`FootprintDay` 里不存任何正文片段。

## 4. 待会签确认项

| # | 事项 | B | A | 结论 |
|---|---|---|---|---|
| 1 | §1 字段与不变量可直接支撑 popup 五个数值 | 已确认（五值均可由 `ReaderSnapshot` 取得） | 已确认（popup 五值实测可显示） | 11:00 前 |
| 2 | §1.4 消息结构与 `index.ts` 单监听实现一致 | 已确认（reader 侧不注册任何监听） | 已确认（`index.ts` 只注册一个 onMessage） | 11:00 前 |
| 3 | §2 Schema 是否够 P3 直接用 | 待确认 | 待确认 | 24:00 前 |
| 4 | §3 key 命名与 E10 批量 flush 方案一致 | 待确认 | 待确认 | 24:00 前 |

会签格式：在下方各写一行「已确认 + 日期」，MUST NOT 只写“OK”。

- 成员 A：已确认 §1（v0.1）字段、不变量与 §1.2 重试语义（不达标不挂宿主、3s 内保留实例重试），2026-12-01；§2 / §3 待 24:00 定稿后再签
- 成员 B：已确认 §1（v0.1）字段与不变量可支撑 `reader.ts` 实现，2026-11-30；§2 / §3 待 24:00 定稿后再签
