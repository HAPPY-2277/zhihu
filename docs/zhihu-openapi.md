# 知乎数据开放平台 · API 接入手册

> - 官方文档：<https://developer.zhihu.com/docs>
> - 抓取日期：2026-12-02
> - 覆盖范围：22 个 API 文档（25 个 HTTP 操作），以及 MCP、CLI/Skill、知乎 OAuth 三种接入方式
> - 用途：供开发者与 AI Agent 检索接口、拼装请求、判断错误与额度
> - 说明：本文按官网文档逐篇整理，字段名、参数大小写、限制条件均保留官方写法；官方更新后以官网为准。

本文把知乎数据开放平台的接口按「搜索 / 热榜 / 直答 / 问题发现 / 创作能力 / 知识库 / 小工具 / 用户数据 / 平台能力」分类汇总，每个接口都给出请求方式、鉴权、参数、响应、错误码和可直接改写的 curl 示例。第 12 章补充 MCP、CLI/Skill、OAuth 三种非 REST 接入方式。

---

## 0. 给 Agent 的读法

### 0.1 按意图选接口

| 我想…… | 用哪个接口 | 端点 |
| --- | --- | --- |
| 搜知乎站内的问题、回答、文章 | 知乎搜索 | `GET /api/v1/content/zhihu_search` |
| 搜全网新闻、官网、外部资料 | 全网搜索 | `GET /api/v1/content/global_search` |
| 看当下知乎热榜 | 知乎热榜 | `GET /api/v1/content/hot_list` |
| 对一个问题直接要综合答案 | 直答 | `POST /v1/chat/completions` |
| 按画像或主题找适合回答的问题 | 问题推荐 | `GET /api/v1/user/question_recommendations` |
| 看一个问题下的回答摘要 | 问题回答 | `GET /api/v1/content/question_answers` |
| 读自己创作的全文 / 评论 / 数据 | 创作能力（4 个接口） | 见第 7 章 |
| 管理、检索、上传知识库 | 知识库（4 个接口） | 见第 8 章 |
| 解析 PDF / 由知乎内容生成 PPT | 小工具（2 个接口） | 见第 9 章 |
| 读本人或已授权用户的公开内容、关注、收藏 | 用户数据（5 个接口） | 见第 10 章 |
| 查今天各接口还剩多少额度 | 额度查询 | `GET /api/v1/quota` |
| 让 AI 客户端直接调用知乎能力 | MCP | 见 12.1 |
| 用命令行 / Skill 让 Agent 自己选能力 | CLI / Skill | 见 12.2 |
| 做第三方知乎登录、代授权用户取数 | OAuth | 见 12.3 |

### 0.2 一次调用的最小步骤

1. 在[个人中心](https://developer.zhihu.com/profile)生成 Access Secret；只放在服务端或本机环境变量里。
2. 选接口，拼 `Authorization` 与 `X-Request-Timestamp` 两个必需请求头。
3. 发请求，先看 HTTP 状态，再**必须**看响应体 `Code`；`Code=0` 才算成功。
4. 失败按 `Code` 分类处理：参数错改参数，鉴权错换凭证，限流退避，额度耗尽停止重试。
5. 异步任务（PDF / PPT）按 `task_id` 轮询，成功后从 `result.url` 下载。

最小 curl 模板（把 URL 和参数换掉即可）：

```bash
curl -G 'https://developer.zhihu.com/api/v1/content/zhihu_search' \
  --data-urlencode 'Query=怎么理解 RAG' \
  -H "Authorization: Bearer ${ZHIHU_ACCESS_SECRET}" \
  -H "X-Request-Timestamp: $(date +%s)" \
  -H 'Content-Type: application/json'
```

Node.js（18+）模板：

```js
const base = 'https://developer.zhihu.com';
const url = new URL('/api/v1/content/zhihu_search', base);
url.searchParams.set('Query', '怎么理解 RAG');

const res = await fetch(url, {
  headers: {
    Authorization: `Bearer ${process.env.ZHIHU_ACCESS_SECRET}`,
    'X-Request-Timestamp': String(Math.floor(Date.now() / 1000)),
    'Content-Type': 'application/json',
  },
});

const body = await res.json();
if (!res.ok || body.Code !== 0) {
  throw new Error(`zhihu api failed: http=${res.status} code=${body.Code} msg=${body.Message}`);
}
console.log(body.Data);
```

### 0.3 统一请求约定

| 项 | 约定 |
| --- | --- |
| Base URL | `https://developer.zhihu.com`（OAuth 另用 `https://openapi.zhihu.com`） |
| 鉴权 | `Authorization: Bearer <your_access_secret>` |
| 时间戳 | `X-Request-Timestamp`：秒级 Unix 时间戳。额度接口明确要求与服务端相差不超过 10 分钟，其他接口同源校验，建议每次请求实时生成 |
| JSON 请求 | `Content-Type: application/json` |
| 表单上传 | `multipart/form-data`；用 curl `-F` 或 SDK 自动生成 boundary，**不要手工设置带 boundary 的 Content-Type** |
| 参数大小写 | 全部区分大小写，如 `Query`、`Count`、`KnowledgeBaseID`、`FavlistUrlToken` |
| URL 编码 | 查询参数必须编码；`Filter` 这类含引号、括号、空格的表达式推荐 `--data-urlencode` 或 SDK 编码 |
| OAuth 代查 | 用户数据类接口可选 `X-OAuth-Token: <oauth_access_token>`；不传查本人，传入查该令牌对应的已授权用户 |
| 流式响应 | 仅直答支持，`stream=true` 时返回 `text/event-stream`，以 `data: [DONE]` 结束 |

### 0.4 响应与错误处理

绝大多数接口返回统一信封：

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {}
}
```

- `Code`：业务状态码，`0` 成功；非 `0` 时 `Data` 通常为 `null`。
- `Message`：给人看的说明，**不要**用它做分支判断。
- `Data`：对象、数组或 `null`，结构见各接口。
- 官方未统一声明 HTTP 状态码与 `Code` 的映射；请同时检查 `res.ok` 与 `body.Code`。
- 直答接口例外：使用 OpenAI 兼容结构，错误为 `{"error": {...}}`，流式错误在 SSE 事件里返回（见 5.1）。
- OAuth 接口例外：直接返回 `access_token` 等字段，不使用 `Code/Message/Data` 信封（见 12.3）。

常见错误码（跨接口汇总；其中 `40001`–`40006`、`50002` 来自小工具与知识库接口，非全局码，各接口详情页仍以原文为准）：

| Code | 含义 | Agent 应做什么 |
| --- | --- | --- |
| `0` | 成功 | 继续 |
| `10001` | 参数错误 | 修正参数，不要原样重试 |
| `20001` | 鉴权或授权失败 | 检查 Access Secret、时间戳、OAuth Token；不要重试 |
| `30001` | 频率、并发或当日额度超限 | 指数退避；持续失败则查额度并停止 |
| `30002` | 额外配置的累计成功次数额度耗尽 | 停止调用，提示充值或换账号 |
| `30003` | 请求被风控拒绝 | 停止重试，检查调用环境 |
| `40001` | 幂等键与请求参数冲突 | 换新的 `Idempotency-Key` 或复用原参数 |
| `40002` | 文件不存在、已过期或不可访问 | 重新上传，不要重试旧 `file_id` |
| `40003` | 活跃任务数超限 | 等已有任务完成后再提交 |
| `40004` | 知识库不存在 | 检查 `KnowledgeBaseID` |
| `40005` | 相同文件正在处理中 | 等待前一次完成，不要并发重传 |
| `40006` | 文件解析失败 | 换文件或检查格式，不要原样重试 |
| `50002` | 知识库检索失败 | 稍后重试 |
| `90001` | 服务内部错误 | 有限次退避重试 |

重试纪律：

- `90001`、网络超时、HTTP 5xx：指数退避 + 抖动，最多 2–3 次。
- `30001`：优先读 `Retry-After`（若有），否则从 2s 起退避；仍失败就查额度。
- `10001`、`20001`、`30002`、`30003`：不要自动重试。
- PDF / PPT 创建任务：带同一个 `Idempotency-Key` 重试是安全的；换参数必须换 key。
- 文件上传、知识库上传：超时或结果未知时**不要自动重试**，先查询或向用户确认，避免重复入库。

分页与异步：

- 分页接口返回 `Paging.IsEnd`、`Paging.NextOffset`、`Paging.Totals`；用服务端给的 `NextOffset`，不要按本页条数自己加。
- `Paging.IsEnd=true` 立即停止；`IsEnd=false` 但缺 `NextOffset` 时停止并报告分页异常，避免死循环。
- PDF / PPT：创建任务 → 每 1–3 秒轮询，逐步退避到 10 秒 → `succeeded` 后下载 `result.url`；下载链接会过期，过期后重新查询任务。

### 0.5 安全与额度

- Access Secret 等同于账号调用凭证：只放服务端、密钥管理服务或本机环境变量；**不要**写进前端代码、仓库、日志、截图、录屏或公开文档。
- 文档中的所有 `<your_access_secret>`、`<oauth_access_token>` 都是占位符；不要把它们替换成真实值后提交。
- 调用他人数据必须走 OAuth，并在请求头传 `X-OAuth-Token`；CLI 只查凭证所属账号，不提供代查参数。
- 先查额度再批量调用：`GET /api/v1/quota` 不消耗业务额度，返回各额度组的 `TotalQuota / TotalUsed / RemainingQuota`。
- 每日免费额度按北京时间 00:00 重置，不结转；同一知乎账号下的多个 Access Secret 共用额度。
- 不要做站外批量爬取、绕过限流、把摘要当全文；摘要字段只用于选型与定位，需要全文时访问原始链接或使用对应全文接口。

---

## 1. 接口总览

共 22 个 API 文档、25 个 HTTP 操作。PDF 解析与 PPT 生成各含「创建 + 查询」多个步骤，在表中合并为一行，详情见第 9 章。

| # | 分类 | API | Method | Path | 额度组 |
| --- | --- | --- | --- | --- | --- |
| 1 | 搜索 | 知乎搜索 | `GET` | `/api/v1/content/zhihu_search` | `zhihu_search` |
| 2 | 搜索 | 全网搜索 | `GET` | `/api/v1/content/global_search` | `global_search` |
| 3 | 热榜 | 知乎热榜 | `GET` | `/api/v1/content/hot_list` | `hot_list` |
| 4 | 直答 | 直答 | `POST` | `/v1/chat/completions` | `zhida_openai` |
| 5 | 问题发现 | 问题推荐 | `GET` | `/api/v1/user/question_recommendations` | `question_discovery` |
| 6 | 问题发现 | 问题回答 | `GET` | `/api/v1/content/question_answers` | `question_discovery` |
| 7 | 创作能力 | 我的创作全文 | `GET` | `/api/v1/user/content_detail` | `creator` |
| 8 | 创作能力 | 我的创作评论 | `GET` | `/api/v1/user/content_comments` | `creator` |
| 9 | 创作能力 | 账号创作数据 | `GET` | `/api/v1/user/creator_account_stats` | `creator` |
| 10 | 创作能力 | 单篇创作数据 | `GET` | `/api/v1/user/creator_content_stats` | `creator` |
| 11 | 知识库 | 知识库列表 | `GET` | `/api/v1/knowledge/bases` | `knowledge` |
| 12 | 知识库 | 知识库内容列表 | `GET` | `/api/v1/knowledge/bases/{KnowledgeBaseID}/items` | `knowledge` |
| 13 | 知识库 | 知识库文件上传 | `POST` | `/api/v1/knowledge/files` | `knowledge` |
| 14 | 知识库 | 知识库检索 | `POST` | `/api/v1/knowledge/search` | `knowledge` |
| 15 | 小工具 | PDF 解析 | `POST` / `POST` / `GET` | `/resources/v1/files` → `/api/v1/pdf-parse/tasks` → `/api/v1/pdf-parse/tasks/{task_id}` | `tools` |
| 16 | 小工具 | PPT 生成 | `POST` / `GET` | `/api/v1/ppt-generation/tasks` → `/api/v1/ppt-generation/tasks/{task_id}` | `tools` |
| 17 | 用户数据 | 用户内容 | `GET` | `/api/v1/user/contents` | `user_data` |
| 18 | 用户数据 | 用户关注 | `GET` | `/api/v1/user/followees` | `user_data` |
| 19 | 用户数据 | 用户收藏 | `GET` | `/api/v1/user/collections` | `user_data` |
| 20 | 用户数据 | 收藏夹列表 | `GET` | `/api/v1/user/favlists` | `user_data` |
| 21 | 用户数据 | 收藏夹内容 | `GET` | `/api/v1/user/favlist_contents` | `user_data` |
| 22 | 平台能力 | 额度查询 | `GET` | `/api/v1/quota` | 不消耗业务额度 |

> 额度组名称与 `GET /api/v1/quota` 的 `APIID` 对齐。各接口的默认次数、低额度账号限制并不都写在各接口页，**以额度查询实时结果为准**；文档中给出默认值的，在对应章节保留。

---

## 2. 常见错误码

| Code | 说明 | 出现位置 |
| --- | --- | --- |
| `0` | 成功 | 全部 |
| `10001` | 参数错误、参数格式不合法、资源不存在 | 全部 |
| `20001` | 鉴权失败、无权限 | 全部 |
| `30001` | 频率限制、并发限制或当日额度超限 | 全部 |
| `30002` | 额外配置的累计成功次数额度耗尽 | 创作、问题发现、小工具、用户数据 |
| `30003` | 请求被风控拒绝 | 问题发现等 |
| `40001` | 幂等键与请求参数冲突 | PDF / PPT 创建任务 |
| `40002` | 文件不存在、已过期或不可访问 | PDF 解析 |
| `40003` | 活跃任务数超限 | PDF / PPT |
| `40004` | 知识库不存在 | 知识库 |
| `40005` | 相同文件正在处理中 | 知识库上传 |
| `40006` | 文件解析失败 | 知识库上传 |
| `50002` | 检索失败，请稍后重试 | 知识库检索 |
| `90001` | 服务内部错误 | 全部 |

---


---

## 3. 搜索

两个搜索接口都返回标题、链接与摘要，适合先定位内容，再打开原文阅读。站内搜索覆盖知乎问题/回答/文章，全网搜索覆盖公开网页。

### 3.1 知乎搜索 API

> **速查**
> - 端点：`GET https://developer.zhihu.com/api/v1/content/zhihu_search`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`
> - 额度组：`zhihu_search`
> - 备注：仅知乎站内内容；`Count` 最大 10；`ContentText` 是内容摘要，不是全文。

#### 接口说明
该接口用于知乎站内内容搜索，返回与查询相关的问题、回答或文章结果。

#### 接口信息

| 说明 | 值 |
| :- | :- |
| HTTP URL | https://developer.zhihu.com/api/v1/content/zhihu_search |
| HTTP Method | GET |

#### 请求参数
##### Header
- Authorization：`Bearer <your_access_secret>`
- X-Request-Timestamp：秒级 Unix 时间戳
- Content-Type：固定值 `application/json`

##### Query

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| Query | String | 是 | 查询关键词 |
| Count | Int32 | 否 | 请求数量，默认 10，最大 10 |
| SortBy | String | 否 | 格式：`字段:方向:(最小值,最大值)`。字段支持 `CommentCount`（评论数）、`VoteUpCount`（赞同数）、`EditTime`（发布时间）、`CreateTime`（创建时间）；方向支持 `asc`（升序）、`desc`（降序）、`none`（仅过滤，保留原有顺序）。不传时降序 |

- `Query` 不能为空。
- 当 `Count <= 0` 时，使用默认值 `10`；超过 `10` 时截断为 `10`。实际结果可能少于请求数量。
- `SortBy` 字段名区分大小写，方向不区分大小写；省略方向或留空时默认降序。范围可省略，包含两端边界，空边界表示不限；边界须为非负整数，且最小值不大于最大值。时间字段使用秒级 Unix 时间戳。例如：`VoteUpCount:desc` 按赞同数降序；`CommentCount:none:(10,)` 仅保留评论数不少于 10 的结果；`VoteUpCount:asc:(10,100)` 筛选赞同数 10～100 并升序排列。参数不合法时返回参数错误。

#### 响应参数

Data：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| HasMore | Bool | 是 | 当前实现固定返回 `false` |
| SearchHashId | String | 是 | 搜索请求标识 |
| Items | Array[Item] | 是 | 搜索结果列表 |
| EmptyReason | String | 否 | 无结果时的原因说明 |

Item：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| Title | String | 是 | 内容标题 |
| Headline | String | 否 | 用户签名|
| ContentType | String | 是 | 内容类型 |
| ContentID | String | 是 | 内容标识 |
| ContentText | String | 是 | 内容摘要 |
| Url | String | 是 | 内容链接（带溯源 UTM 参数） |
| CommentCount | Int32 | 是 | 评论数 |
| VoteUpCount | Int32 | 是 | 赞同数 |
| AuthorName | String | 是 | 作者昵称 |
| AuthorAvatar | String | 是 | 作者头像 |
| AuthorBadge | String | 是 | 作者认证图标 |
| AuthorBadgeText | String | 是 | 作者认证文案 |
| EditTime | Int32 | 是 | 发布时间或更新时间戳 |
| CreateTime | Int32 | 是 | 创建时间|
| CommentInfoList | Array[CommentInfo] | 否 | 精选评论 |
| AuthorityLevel | String | 是 | 权威等级 |
| RankingScore | Float32 | 是 | 排序分数 |

CommentInfo：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| Content | String | 是 | 评论内容 |

响应示例：
``` json
{
    "Code": 0,
    "Message": "success",
    "Data": {
        "HasMore": false,
        "SearchHashId": "1234567890",
        "Items": [
            {
                "Title": "RAG 评测方法综述",
                "ContentType": "Article",
                "ContentID": "123456789",
                "ContentText": "本文介绍了主流 RAG 评测框架，包括 RAGAS、TruLens ...",
                "Url": "https://zhuanlan.zhihu.com/p/123456789?utm_medium=openapi_platform&utm_source=c2f012356e63",
                "CommentCount": 15,
                "VoteUpCount": 128,
                "AuthorName": "张三",
                "AuthorAvatar": "https://picx.zhimg.com/example.jpg",
                "AuthorBadge": "",
                "AuthorBadgeText": "",
                "EditTime": 1710000000,
                "CommentInfoList": [],
                "AuthorityLevel": "2",
                "RankingScore": 0.98
            }
        ]
    }
}
```

#### 错误码说明

| 错误码 | 说明 |
| - | - |
| 0 | 成功 |
| 10001 | 参数错误 |
| 20001 | 鉴权失败 |
| 30001 | 频率限制 |
| 90001 | 内部错误 |

#### 代码示例
Curl 请求示例:
``` shell
curl -G 'https://developer.zhihu.com/api/v1/content/zhihu_search' \
  --data-urlencode 'Query=怎么理解rave文化' \
  -d 'Count=5' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

### 3.2 全网搜索 API

> **速查**
> - 端点：`GET https://developer.zhihu.com/api/v1/content/global_search`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`
> - 额度组：`global_search`
> - 备注：全网公开内容；`Count` 最大 20；`SearchDB` 可选 `all` / `realtime` / `static`。

#### 接口说明
该接口用于全网内容搜索。

#### 接口信息

| 说明 | 值                                                        |
| :- |:---------------------------------------------------------|
| HTTP URL | https://developer.zhihu.com/api/v1/content/global_search |
| HTTP Method | GET                                                      |

#### 请求参数
##### Header
- Authorization：`Bearer <your_access_secret>`
- X-Request-Timestamp：秒级 Unix 时间戳
- Content-Type：固定值 `application/json`
##### Query

|名称|类型|必填|说明|
| :- | :- | :- | :- |
| Query | String | 是 | 查询关键词 |
| Count | Int32 | 否 | 请求数量，默认 10，最大 20 |
| Filter | String | 否 | 高级语法筛选表达式。作为 URL Query 参数传入时需进行 URL 编码，推荐使用 `--data-urlencode` 或 SDK 参数编码能力 |
| SearchDB | String | 否 | 索引库选择，默认 `all` |

##### SearchDB 索引库选择

| 值 | 说明 |
| :- | :- |
| `all` | 全部索引库，默认值 |
| `realtime` | 仅搜索实时库 |
| `static` | 仅搜索静态库 |

##### Filter 高级语法

`Filter` 用于按站点、发布时间等条件过滤搜索结果。

支持字段：

| 字段 | 含义 | 类型 | 示例 |
| :- | :- | :- | :- |
| host | 站点域名 | String | `host=="example.com"` |
| publish_time | 发布时间，秒级时间戳 | Int64 | `publish_time>=1778494631` |

支持操作符：

- `host` 支持 `==`、`!=`，字符串值必须使用双引号。`host=="zhihu.com"` 及其子域名不支持，如需搜索仅知乎站内内容，请直接使用 `zhihu_search` 接口。
- `publish_time` 支持 `==`、`!=`、`>`、`>=`、`<`、`<=`，数字值不使用引号。



支持逻辑符：

- `AND`、`OR` 必须大写。
- `AND` 优先级高于 `OR`。
- 可以使用括号 `()` 明确控制优先级。

示例：

```text
host=="example.com"
host=="example.com" AND publish_time>=1778494631
(host=="example.com" OR host=="news.example.com") AND publish_time>1778494631
```

#### 响应参数

Data：

|参数名|类型|是否必返|描述|
| :- | :- | :- | :- |
| HasMore | Bool | 是 | 是否有下一页数据 |
| Items | Array[Item] | 是 | 内容数据列表 |

Item：

|参数名|类型|是否必返| 描述                             |
| :- | :- | :- |:-------------------------------|
| Title | String | 是 | 内容标题                           |
| ContentType | String | 是 | 内容类型，如回答、文章                    |
| ContentID | String | 是 | 内容 Token                       |
| ContentText | String | 是 | 内容摘要，高亮部分用 <em> 标签表示           |
| Url | String | 是 | 内容链接（带溯源 UTM 参数） |
| CommentCount | Int32 | 是 | 评论数                            |
| VoteUpCount | Int32 | 是 | 赞同数                            |
| AuthorName | String | 是 | 作者昵称，匿名时，展示为：知乎用户              |
| AuthorAvatar | String | 是 | 作者头像                           |
| AuthorBadge | String | 是 | 认证标图片 Url                      |
| AuthorBadgeText | String | 是 | 认证文案                           |
| EditTime | Int64 | 是 | 最后编辑时间戳，如 1745486539           |
| CommentInfoList | Array[CommentInfo] | 否 | 精选评论                           |
| AuthorityLevel  | String             | 是 | 权威等级（1 低权威，2 中权威，3 高权威，4 超高权威） |

CommentInfo:

|参数名|类型|是否必选|描述|
| :- | :- | :- | :- |
| Content | String | 是 | 评论内容 |

##### 响应示例
``` json
{
    "Code": 0,
    "Message": "success",
    "Data": {
        "HasMore": false,
        "Items": [{
            "Title": "ChatGPT现在还值得开会员吗？",
            "ContentType": "Answer",
            "ContentID": "1903044959663284716",
            "ContentText": "首先要澄清一个常见误解：ChatGPT的免费版和付费版使用的是不同模型与功能配置，体验差距确实很大。很多人用了一下免费版就觉得"就这？"，其实是没体验过付费版完整的能力，比如文件上传、多模态理解等功能。\n虽然免费版目前也使用了GPT-4-turbo模型，但功能上仍有限，例如不能用代码解释器、不支持上传文件、无长期记忆能力等，而且还有使用频率限制。\n相比之下，花20美金开通的付费版支持更多高级功能，比如处理图片、文档、复杂代码分析、图表生成等，在实际使用中效率和精度明显提升。\n如果你每天只是问几句闲聊或搜索类问题，的确不必付费，国产的一些大模型（如DeepSeek、Kimi）也能胜任。但如果你依赖它来工作学习、频繁做复杂任务，这20美元绝对是值得投入的，光省下的时间就够本。\n最后不建议拼会员，多人共用一个账号容易导致模型输出错乱，影响效果；账号安全、IP污染等问题也无法忽视。一个账号专人使用，才是最稳定、最优的体验方式。",
            "Url": "https://www.zhihu.com/answer/1903044959663284716?utm_medium=openapi_platform&utm_source=c2f012356e63",
            "CommentCount": 22,
            "VoteUpCount": 18,
            "AuthorName": "时光纪",
            "AuthorAvatar": "https://picx.zhimg.com/50/v2-84ce3330420f9332a1d69d4cd1f10c2f_l.jpg?source=f1558865",
            "AuthorBadge": "",
            "AuthorBadgeText": "",
            "EditTime": 1748355858,
            "CommentInfoList": [{
                "Content": "没啥区别，免费也是4o 收费你也是用4o 那o1 o3都跟智障似的 4o也差不多，但是他比较快。 本月开始不续费了，换了gemini2.5 强太多了，除了think太啰嗦，翻译还是得用回不think的模型"
            }, {
                "Content": "免费版现在也可以用gpt4o啊，只不过有限制，用的不多也够用"
            }],
            "AuthorityLevel":"2",
        }, {
            "Title": "ChatGPT电脑桌面版安装指南+使用技巧（超详细）",
            "ContentType": "Article",
            "ContentID": "18698154193",
            "ContentText": " macOS 版本：14及以上\n 处理器： 建议使用M1芯片或更新的Mac电脑，以获得最佳性能（旧款设备可能出现卡顿）。\n 下载步骤：\n1.打开浏览器，打开 OpenAI 官方下载页面：https://openai.com/chatgpt/desktop/\n2.点击 "Download for macOS" 按钮，开始下载。\n安装步骤：\n1.下载完成后，双击 .dmg 文件，将 ChatGPT 应用拖动到 "应用程序" 文件夹。\n2.如果系统提示 "来自未知开发者"，请在 "系统偏好设置">"安全性与隐私" 中点击 "仍要打开"。\n安装完成： 完成以上步骤，macOS 用户即可正常使用桌面版 ChatGPT。\n 2. Windows 用户安装指南系统时区设置： 需将电脑系统地区和时区设置为阿美莉卡（或其他OpenAI支持服务的地区）。\n1.打开电脑的"设置">"时间和语言">"日期和时间"。\n2.在"自动设置时区"中，先关闭自动设置，然后在"时区"中选择阿美莉卡（或OpenAI支持的地区）的时区。\n下载步骤：\n1.设置好之后，打开OpenAI 官方下载页面： https://openai.com/chatgpt/desktop/\n2.点击 "Download for Windows" 按钮。\n安装步骤：\n1.浏览器会自动打开到微软应用商店页面。\n2.点击 "View in Store/在Microsoft Store中查看" 按钮，跳转到微软应用商店，按照提示完成安装。\n安装完成： 完成以上步骤，Windows 用户即可正常使用桌面版 ChatGPT。\n 三、ChatGPT桌面版使用技巧安装好 ChatGPT 桌面版之后，如何充分利用它的功能，提高效率呢？\n接下来，我分享一些实用的使用技巧：\n1. 快捷键：使用快捷键可以随时随地唤出 ChatGPT，无需切换窗口，非常便捷。\nmacOS： Option + 空格Windows： Alt + 空格 (可以自定义)2. 多模态输入：截图功能： 遇到问题，直接截图发给ChatGPT，它可以帮你分析解读，无论是编程题、Excel 表格，还是其他数据报表，通通不在话下。拍照功能： 拍照上传，可以让 ChatGPT 解答数学题、识别物体等。多文件上传： 可一次性上传多个文档，让 ChatGPT 帮你总结、归纳。3. 高级语音模式：点击输入框右侧的语音图标，即可开始与 ChatGPT 进行语音对话。免费用户也可以体验高级语音模式（有体验时长限制），ChatGPT Plus用户可以享受更长时间的语音对话。4. 多窗口支持：在桌面版中，你可以同时打开多个对话窗口，方便你同时进行多个任务。设置方式：鼠标放到左侧栏相应对话后的"···"，在选项弹窗中选择"在伴随浮窗中打开"。5. 自定义快捷键：如果你觉得默认的快捷键用着不习惯，可以在系统设置中自定义快捷键，让操作更加顺手。设置方式：点击左下角的账号头像>设置>应用，选择"伴随浮窗热键"进行更改。6. 直接启动第三方应用（macOS 独享）：macOS的ChatGPT Plus/Pro和Teams订阅用户，可以直接在ChatGPT中启动VS Code、Xcode、Terminal等第三方应用，进行跨应用协作。对于编辑器类应用，ChatGPT能够读取最前窗口的完整内容；对于终端类应用，可以读取最后200行内容。四、桌面版跟网页版有什么不一样？ChatGPT 桌面版和网页版虽然都使用相同的模型，但使用体验却大相径庭。\n来看一下两者之间的主要区别：\n如果你是一个经常要用的ChatGPT的用户，从效率和功能角度看，桌面版无疑是更好的选择。\n五、ChatGPT Plus或Pro方法不管是哪个端，如果你想解锁ChatGPT的全部功能，包括o1模型、sora、task、高级语音模式等，就需要订阅 ChatGPT Plus或者Pro。\n具体可以看⬇️：\nChatGPT Plus如何升级订阅最新方法全网汇总以上。\n如果有啥疑问也可以在留言告诉我。",
            "Url": "https://zhuanlan.zhihu.com/p/18698154193?utm_medium=openapi_platform&utm_source=c2f012356e63",
            "CommentCount": 15,
            "VoteUpCount": 27,
            "AuthorName": "文字机器凸哥",
            "AuthorAvatar": "https://picx.zhimg.com/50/v2-df39523084f28b407d21394b6210653c_l.jpg?source=f1558865",
            "AuthorBadge": "",
            "AuthorBadgeText": "",
            "EditTime": 1753954052,
            "CommentInfoList": [{
                "Content": "今天发现有桌面端 下下来后才发现似乎与网页端没什么区别 伴随浮窗无法使用 alt+space快捷键仅仅是呼出/隐藏桌面端主窗口 不知道为什么"
            }, {
                "Content": "显示网络设置有问题咋办[发呆]"
            }],
            "AuthorityLevel":"1",
        }]
    }
}
```


#### 代码示例
Curl 请求示例:
``` shell
curl -G 'https://developer.zhihu.com/api/v1/content/global_search' \
  --data-urlencode 'Query=怎么理解rave文化' \
  --data-urlencode 'Filter=host=="example.com" AND publish_time>=1778494631' \
  --data-urlencode 'SearchDB=all' \
  -d 'Count=5' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

Go 语言请求示例:
``` go
package main

import (
    "flag"
    "fmt"
    "io"
    "net/http"
    "net/url"
    "time"
)

const (
    RequestGlobalSearchURL = "https://developer.zhihu.com/api/v1/content/global_search"
)

func main() {
    accessSecret := flag.String("access-secret", "", "Access secret for Bearer authentication")
    query := flag.String("query", "chatgpt", "Search query")
    count := flag.Int("count", 10, "Number of results to return")
    filter := flag.String("filter", "", "Advanced filter expression")
    searchDB := flag.String("search-db", "", "Search index: all, realtime, static")
    flag.Parse()

    response, err := RequestGlobalSearch(*accessSecret, *query, *count, *filter, *searchDB)
    if err != nil {
        fmt.Printf("Failed to request global search: %v\n", err)
        return
    }

    fmt.Printf("response: %+v\n", response)
}

func RequestGlobalSearch(accessSecret string, query string, count int, filter string, searchDB string) (string, error) {
    params := url.Values{}
    params.Set("Query", query)
    params.Set("Count", fmt.Sprintf("%d", count))
    if filter != "" {
        params.Set("Filter", filter)
    }
    if searchDB != "" {
        params.Set("SearchDB", searchDB)
    }

    req, err := http.NewRequest("GET", RequestGlobalSearchURL, nil)
    if err != nil {
        return "", fmt.Errorf("failed to create request: %w", err)
    }

    req.URL.RawQuery = params.Encode()
    req.Header.Set("Authorization", "Bearer "+accessSecret)
    req.Header.Set("X-Request-Timestamp", fmt.Sprintf("%d", time.Now().Unix()))

    client := &http.Client{}
    resp, err := client.Do(req)
    if err != nil {
        return "", fmt.Errorf("failed to send request: %w", err)
    }
    defer func() {
        if err := resp.Body.Close(); err != nil {
            fmt.Printf("Failed to close response body: %v\n", err)
        }
    }()

    body, err := io.ReadAll(resp.Body)
    if err != nil {
        return "", fmt.Errorf("failed to read response: %w", err)
    }

    return string(body), nil
}
```

---

## 4. 热榜

按当前热度返回知乎热榜条目，适合做选题、追热点和给回答补充时效背景。

### 4.1 知乎热榜 API

> **速查**
> - 端点：`GET https://developer.zhihu.com/api/v1/content/hot_list`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`
> - 额度组：`hot_list`
> - 备注：`Limit` 默认 30、最大 30；`<=0` 或 `>30` 都回退为 30。

#### 接口说明
获取当前知乎热榜内容，返回结构化的标题、链接、缩略图与摘要列表。

#### 接口信息

| 说明 | 值 |
| - | - |
| HTTP URL | https://developer.zhihu.com/api/v1/content/hot_list |
| HTTP Method | GET |

#### 请求参数
##### Header
- Authorization：`Bearer <your_access_secret>`
- X-Request-Timestamp：秒级 Unix 时间戳
- Content-Type：固定值 `application/json`

##### Query

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| Limit | Int32 | 否 | 返回数量，默认 30，最大 30 |

说明：

- 当 `Limit <= 0` 或 `Limit > 30` 时，服务端会自动回退为 `30`。

#### 响应参数

Data：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| Total | Int64 | 是 | 实际返回的热榜条数 |
| Items | Array[Item] | 是 | 热榜内容列表 |

Item：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| Title | String | 是 | 热榜标题 |
| Url | String | 是 | 热榜对应的知乎链接 |
| ThumbnailUrl | String | 是 | 缩略图 URL，无封面图时为空字符串 |
| Summary | String | 是 | 内容摘要，无摘要时为空字符串 |

说明：

- 当前仅返回问题和文章两类热榜内容。
- `ThumbnailUrl` 和 `Summary` 始终返回，无数据时值为 `""`。

响应示例：
``` json
{
    "Code": 0,
    "Message": "success",
    "Data": {
        "Total": 2,
        "Items": [
            {
                "Title": "如何评价某个热点问题？",
                "Url": "https://www.zhihu.com/question/123456789",
                "ThumbnailUrl": "https://pic1.zhimg.com/v2-d4b0f8158e064dbcc71eb6ce970230a9.jpg",
                "Summary": "这是该问题的内容摘要"
            },
            {
                "Title": "一篇正在热榜上的文章标题",
                "Url": "https://zhuanlan.zhihu.com/p/987654321",
                "ThumbnailUrl": "",
                "Summary": ""
            }
        ]
    }
}
```

#### 错误码说明

| 错误码 | 说明 |
| - | - |
| 0 | 成功 |
| 20001 | 鉴权失败 |
| 30001 | 频率限制 |
| 90001 | 内部错误 |

#### 代码示例
Curl 请求示例:
``` shell
curl 'https://developer.zhihu.com/api/v1/content/hot_list?Limit=10' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

---

## 5. 直答

知乎直答是唯一支持流式输出的接口，使用 OpenAI 兼容的 `/v1/chat/completions` 结构。适合“直接要一个综合答案”，不适合需要逐条溯源原文的场景。

### 5.1 直答 API

> **速查**
> - 端点：`POST https://developer.zhihu.com/v1/chat/completions`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`
> - 额度组：`zhida_openai`
> - 备注：仅支持 `model`、`messages`、`stream` 三个字段；`stream=true` 返回 SSE，以 `data: [DONE]` 结束。

#### 接口说明

该接口提供知乎直答 3 个模型档位：快速回答、深度思考、智能思考。

当前支持 3 个请求字段：

- `model`
- `messages`
- `stream`

#### 接口信息

| 说明 | 值 |
| :- | :- |
| HTTP URL | `https://developer.zhihu.com/v1/chat/completions` |
| HTTP Method | `POST` |
| 请求类型 | `application/json` |
| 响应类型 | `application/json`（`stream=false`） / `text/event-stream`（`stream=true`） |

#### 鉴权

Header：

- `Authorization: Bearer <your_access_secret>`
- `X-Request-Timestamp: <unix_seconds>`

说明：

- 当前统一使用 Access Secret 的 Bearer 鉴权语义。
- `X-Request-Timestamp` 为秒级 Unix 时间戳。

#### 请求参数

##### Body

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| `model` | String | 是 | 模型档位，支持 `zhida-fast-1p5`、`zhida-thinking-1p5`、`zhida-agent` |
| `messages` | Array[Message] | 是 | 对话消息列表 |
| `stream` | Bool | 否 | 是否流式返回，默认 `false` |

Message：

| 名称 | 类型 | 必填 | 说明   |
| :- | :- |:---|:-----|
| `role` | String | 是  | 消息角色 |
| `content` | String | 是  | 问题内容 |

#### 响应说明

##### 非流式（`stream=false`）

```json
{
  "id": "chatcmpl-xxxx",
  "object": "chat.completion",
  "created": 1740470400,
  "model": "zhida-thinking-1p5",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "reasoning_content": "先给出分析过程...",
        "content": "..."
      },
      "finish_reason": "stop"
    }
  ]
}
```

##### 流式（`stream=true`）

```text
data: {"id":"chatcmpl-xxxx","object":"chat.completion.chunk","created":1740470400,"model":"zhida-thinking-1p5","choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"先分析背景"},"finish_reason":null}]}

data: {"id":"chatcmpl-xxxx","object":"chat.completion.chunk","created":1740470400,"model":"zhida-thinking-1p5","choices":[{"index":0,"delta":{"content":"最终回答片段"},"finish_reason":null}]}

data: {"id":"chatcmpl-xxxx","object":"chat.completion.chunk","created":1740470400,"model":"zhida-thinking-1p5","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}

data: [DONE]
```

说明：

- 服务端会发送心跳注释：`: keep-alive`

#### 错误响应

```json
{
  "error": {
    "message": "xxx",
    "type": "invalid_request_error",
    "param": "model",
    "code": "model_not_found"
  }
}
```

流式中途错误（HTTP 200 已发出）返回：

```text
data: {"id":"chatcmpl-xxxx","object":"chat.completion.chunk","created":1740470400,"model":"zhida-thinking-1p5","choices":[{"index":0,"delta":{},"finish_reason":"error"}],"error":{"message":"Internal server error","type":"server_error","code":"internal_error"}}

data: [DONE]
```

#### 注意事项

1. 当前仅保证 `model/messages/stream` 三个字段的能力语义。
2. 其他请求字段当前不作为正式支持能力，不保证生效。
3. `id` 在同一次流式响应中保持一致。
4. `model` 为必填，缺失时返回 `missing_required_parameter`。
5. 支持 role、content 上下文传参的模型：`zhida-fast-1p5`、`zhida-thinking-1p5`。
6. 实际可用模型还会受租户授权配置影响。

---

## 6. 问题发现

面向“我今天回答什么”的场景：问题推荐按画像或主题给题，问题回答给出该题下已有回答的摘要，便于判断竞争情况与切入角度。两个接口共用“问题发现”额度。

### 6.1 问题推荐 API

> **速查**
> - 端点：`GET https://developer.zhihu.com/api/v1/user/question_recommendations`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`
> - 额度组：`question_discovery`
> - 备注：`Query` 可省略（按画像推荐）；`Query=` 或纯空白会返回 `10001`；`Count` 范围 1–20，不支持分页。

#### 接口说明

根据当前 Access Secret 所属用户的画像，或用户指定的主题，推荐适合回答的知乎问题。

#### 请求

```http
GET /api/v1/user/question_recommendations
```

请求头使用开放平台统一 Bearer 鉴权，并携带秒级 `X-Request-Timestamp`。

| Query 参数 | 类型 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `Query` | String | 否 | — | 主题关键词。未提供时按当前用户画像推荐；提供时按主题推荐，去除首尾空白后不能为空 |
| `Count` | Int32 | 否 | `5` | 返回数量，范围 `1-20` |

不传 `Query` 与传空字符串含义不同：`?Count=5` 使用画像推荐，`?Query=人工智能&Count=5` 使用主题推荐，`?Query=` 或纯空白返回 `10001`。两种模式均使用当前账号身份。

#### 响应

`Data.Items` 中每个元素包含：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `Title` | String | 问题标题 |
| `Url` | String | 问题链接 |

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "Items": [
      {
        "Title": "如何理解 AI Agent？",
        "Url": "https://www.zhihu.com/question/123"
      }
    ]
  }
}
```

两种推荐模式与问题回答共用“问题发现”额度，默认每个租户每个自然日 100 次，未实名等低额度用户为 10 次；实际额度以额度查询结果为准。返回条目可能不足 `Count` 或为空，不支持分页。

日额度耗尽返回 `30001`，可查询“问题发现”剩余额度区分每日额度与短时限制，避免持续重试。

#### 错误码

| Code | 说明 |
| --- | --- |
| `10001` | 参数错误 |
| `20001` | 鉴权或授权失败 |
| `30001` | 调用频率、并发限制或当日额度超过限制 |
| `30002` | 额外配置的累计成功次数额度耗尽 |
| `30003` | 请求被风控拒绝 |
| `90001` | 服务内部错误 |

### 6.2 问题回答 API

> **速查**
> - 端点：`GET https://developer.zhihu.com/api/v1/content/question_answers`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`
> - 额度组：`question_discovery`
> - 备注：`QuestionUrl` 必填；`Limit` 范围 1–50；用 `Paging.NextOffset` 翻页。

#### 接口说明

获取一个知乎问题下的回答列表。`Summary` 是服务返回的内容摘要或截取文本，不额外生成 AI 摘要，也不代表回答全文。

#### 请求

```http
GET /api/v1/content/question_answers
```

请求头使用开放平台统一 Bearer 鉴权，并携带秒级 `X-Request-Timestamp`。

| Query 参数 | 类型 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `QuestionUrl` | String | 是 | — | 完整的知乎问题 URL |
| `Offset` | Int64 | 否 | `0` | 分页偏移，不能为负数 |
| `Limit` | Int64 | 否 | `20` | 返回数量，范围 `1-50` |

#### 响应

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `Items` | Array | 回答摘要列表 |
| `Items[].ContentType` | String | 固定为 `answer` |
| `Items[].ContentToken` | String | 回答 Token |
| `Items[].Url` | String | 回答链接 |
| `Items[].Summary` | String | 服务返回的回答摘要或截取文本 |
| `Paging.IsEnd` | Bool | 是否已到最后一页 |
| `Paging.NextOffset` | Int64 | 下一页偏移；IsEnd=true 时可省略 |
| `Paging.Totals` | Int64 | 回答总数；未提供时可能不返回 |

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "Items": [
      {
        "ContentType": "answer",
        "ContentToken": "456",
        "Url": "https://www.zhihu.com/question/123/answer/456",
        "Summary": "这是一段回答摘要……"
      }
    ],
    "Paging": {
      "IsEnd": true,
      "Totals": 1
    }
  }
}
```

本接口与问题推荐共用“问题发现”额度，默认每个租户每个自然日 100 次，未实名等低额度用户为 10 次；实际额度以额度查询结果为准。

#### 分页说明

无效或无摘要的回答会被过滤，因此单页 `Items` 数量可能少于 `Limit`，甚至为空。请使用服务返回的分页字段，不按过滤后的条数重新计算。

- `Paging.IsEnd=false` 时，按需将 `Paging.NextOffset` 作为下一次请求的 `Offset`。
- `Paging.IsEnd=true` 时停止翻页。请勿根据 `Items` 数量判断结束或自行计算偏移。
- 若 `IsEnd=false` 但缺少 `NextOffset`，停止自动翻页并报告分页信息不完整，避免重复请求。
- `Paging.Totals` 可能包含被过滤的项，不保证等于最终可读取的摘要数。

#### 错误码

| Code | 说明 |
| --- | --- |
| `10001` | 问题 URL 或分页参数错误，或者问题不存在 |
| `20001` | 鉴权或授权失败 |
| `30001` | 调用频率、并发限制或当日额度超过限制 |
| `30002` | 额外配置的累计成功次数额度耗尽 |
| `30003` | 请求被风控拒绝 |
| `90001` | 服务内部错误 |

---

## 7. 创作能力

读取 Access Secret 所属账号自己的创作数据：全文、评论、账号级统计与单篇统计。四个接口共用“创作能力”额度。

### 7.1 我的创作全文 API

> **速查**
> - 端点：`GET https://developer.zhihu.com/api/v1/user/content_detail`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`
> - 额度组：`creator`
> - 备注：`ContentUrl` 必填，必须是当前账号本人的创作链接；响应返回全文 `Body`。

#### 接口说明

获取当前 Access Secret 所属用户自己创作内容的全文。支持回答、文章、想法和视频。

| 说明 | 值 |
| :- | :- |
| HTTP URL | https://developer.zhihu.com/api/v1/user/content_detail |
| HTTP Method | GET |

仅支持本人已发布的内容。草稿、未发布或其他不可用状态的内容不在支持范围内。

#### 请求参数

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| ContentUrl | String | 是 | 当前用户创作的回答、文章、想法或视频链接 |

成功响应的 `Data` 包含 `ContentType`、`ContentToken`、`Url`、`Title` 和全文 `Body`。链接无效、内容不存在或作者不属于当前用户时返回参数错误，响应不会泄露作者归属信息。

```shell
curl -G 'https://developer.zhihu.com/api/v1/user/content_detail' \
  --data-urlencode 'ContentUrl=https://www.zhihu.com/question/1/answer/2' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

#### 响应字段与边界

以下字段均位于 `Data` 中。

| 字段 | 类型 | 说明 |
|---|---|---|
| ContentType | String | 内容类型：answer、article、pin 或 zvideo |
| ContentToken | String | 内容标识，保留字符串精度 |
| Url | String | 内容链接 |
| Title | String | 内容标题，可能为空字符串 |
| Body | String | 正文，可能包含 HTML；展示时转义或安全清洗 |

视频类型仅返回关联正文，不提供视频文件下载。没有可用正文时返回内容不可用，不把空 Body 宣称为全文。

支持知乎 HTTPS 链接 `/answer/{id}`、`/question/{id}/answer/{id}`、`/p/{id}`（文章）、`/pin/{id}`、`/zvideo/{id}`。内容归属必须通过服务端验证，无法确认归属时不返回正文。全文与评论分别调用。

#### 鉴权、额度和错误

仅支持当前 Access Secret 所属账号。请求 Header 为 `Authorization: Bearer <your_access_secret>`、`X-Request-Timestamp: <unix_seconds>`；不接受 OAuth 身份切换。服务端从凭证解析本人身份，不能通过参数指定他人。

本接口与本人评论、账号统计、单篇统计共用“创作能力”额度，默认每个租户每个自然日共计 500 次，未实名等低额度用户为 10 次。实际额度以 [额度查询](https://developer.zhihu.com/docs?key=quota) 为准。问题推荐和回答摘要共用独立的“问题发现”额度。

成功响应包含 `Code`、`Message` 和 `Data`。

##### 错误码

| Code | 说明 |
|---|---|
| `0` | 请求成功 |
| `10001` | 参数错误或内容不可用 |
| `20001` | 鉴权或授权失败 |
| `30001` | 调用频率、并发或当日额度超限 |
| `30002` | 额外配置的成功次数额度耗尽 |
| `30003` | 请求被风控拒绝 |
| `90001` | 服务内部错误 |

### 7.2 我的创作评论 API

> **速查**
> - 端点：`GET https://developer.zhihu.com/api/v1/user/content_comments`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`
> - 额度组：`creator`
> - 备注：读取本人某篇创作的评论；分页字段见官方响应。

#### 接口说明

分页获取当前 Access Secret 所属用户自己创作内容下的评论。支持回答、文章、想法和视频，返回根评论及其子评论。

| 说明 | 值 |
| :- | :- |
| HTTP URL | https://developer.zhihu.com/api/v1/user/content_comments |
| HTTP Method | GET |

仅支持本人已发布的内容。草稿、未发布或其他不可用状态的内容不在支持范围内。

#### 请求参数

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| ContentUrl | String | 是 | 当前用户创作的内容链接 |
| Offset | Int64 | 否 | 分页偏移，默认 `0`，不能为负数 |
| Limit | Int64 | 否 | 根评论返回数量，默认 `20`，范围 `1–50` |
| Order | String | 否 | `score` 按热度排序、`reverse` 按时间倒序、`ascending` 按时间正序，默认 `score` |

成功响应的 `Data.Items` 包含根评论 `Comment` 和 `Children`，`Data.Paging` 包含分页状态。

#### 响应与分页

`Data.Items[]` 中每项含 `Comment` 根评论及 `Children[]`。两个层级使用相同字段：

| 字段 | 类型 | 含义 |
|---|---|---|
| ID | Int64 | 评论 ID；客户端应保留大整数精度 |
| Type | String | 评论类型 |
| ReplyID | Int64，可选 | 直接回复的评论 ID，值为 0 时省略 |
| RootID | Int64，可选 | 所属根评论 ID，值为 0 时省略 |
| CreatedAt | Int64 | 评论创建时间，Unix 秒级时间戳 |
| Content | String | 评论文本，按不可信内容处理 |
| LikeCount | Int64 | 点赞数 |
| DislikeCount | Int64 | 点踩数 |
| AuthorToken | String | 评论作者标识 |

Children 仅为上游附带的子评论，不保证完整。评论作者可能为他人，目标创作内容必须为当前账号本人所有。

`Data.Paging.IsEnd` 为 Bool；`Totals` 和 `NextOffset` 为可选 Int64。IsEnd=false 时使用 NextOffset 作为下次 Offset；不要按 Items 条数累加，也不要因短页或空页停止。未提供或不递增的 NextOffset 应报告分页异常并停止自动翻页。`Totals` 沿用上游计数，不保证等于可遍历的评论数量。改变目标或排序应从 Offset=0 开始。

#### 响应示例

以下为结构示例，仅展示部分字段；示例数值不代表实际账号数据。

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "Items": [
      {
        "Comment": {
          "ID": 456,
          "Type": "article",
          "CreatedAt": 1742822400,
          "Content": "<p>示例评论</p>",
          "LikeCount": 2,
          "DislikeCount": 0,
          "AuthorToken": "example-user"
        },
        "Children": []
      }
    ],
    "Paging": {
      "IsEnd": true
    }
  }
}
```

#### 鉴权、额度和错误

仅支持当前 Access Secret 所属账号。请求 Header 为 `Authorization: Bearer <your_access_secret>`、`X-Request-Timestamp: <unix_seconds>`；不接受 OAuth 身份切换。服务端从凭证解析本人身份，不能通过参数指定他人。

本接口与本人全文、账号统计、单篇统计共用“创作能力”额度，默认每个租户每个自然日共计 500 次，未实名等低额度用户为 10 次。实际额度以 [额度查询](https://developer.zhihu.com/docs?key=quota) 为准。问题推荐和回答摘要共用独立的“问题发现”额度。

成功响应包含 `Code`、`Message` 和 `Data`。

##### 错误码

| Code | 说明 |
|---|---|
| `0` | 请求成功 |
| `10001` | 参数错误或内容不可用 |
| `20001` | 鉴权或授权失败 |
| `30001` | 调用频率、并发或当日额度超限 |
| `30002` | 额外配置的成功次数额度耗尽 |
| `30003` | 请求被风控拒绝 |
| `90001` | 服务内部错误 |

### 7.3 账号创作数据 API

> **速查**
> - 端点：`GET https://developer.zhihu.com/api/v1/user/creator_account_stats`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`
> - 额度组：`creator`
> - 备注：日期必须成对提供或同时省略；省略时用服务默认统计范围，不承诺固定天数。

#### 接口说明

获取当前 Access Secret 所属创作者的账号维度数据，包括内容指标、创作数量、粉丝概览和可用的受众画像。

| 说明 | 值 |
| :- | :- |
| HTTP URL | https://developer.zhihu.com/api/v1/user/creator_account_stats |
| HTTP Method | GET |

#### 请求参数

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| ContentType | String | 否 | `all`、`answer`、`article`、`pin` 或 `zvideo`，默认 `all` |
| StartDate | String | 否 | 开始日期，格式 `YYYY-MM-DD`，需与 EndDate 同时提供 |
| EndDate | String | 否 | 结束日期，格式 `YYYY-MM-DD`，不得早于 StartDate |

成功响应的 `Data` 包含 `Metrics`、`Audience`、`CreationCounts`、`Followers`、`FollowerDetails` 和 `FollowerProfile`；上游未提供的可选指标会省略。

#### 响应字段

| Data 字段 | 类型 | 含义 |
|---|---|---|
| ContentType | String | 规范化后的内容类型 |
| Metrics | Object，可选 | 内容指标，详见下文 Metrics 字段表 |
| Audience | Object，可选 | 受众画像及可选 Status/Reason |
| CreationCounts | Object，可选 | Answer、Article、Video、Follower 数量（Int64） |
| Followers | Object，可选 | 粉丝概览，详见 Followers（FollowerSummary）字段表 |
| FollowerDetails | Object，可选 | Daily 日序列、Today 与 Period 周期数据 |
| FollowerProfile | Object，可选 | 画像及互动对象，需结合 Status/Reason 使用 |

日期必须成对提供或同时省略；省略时使用服务默认统计范围，不承诺固定天数。

##### 字段阅读说明

JSON 字段名区分大小写。可选数值指标未返回时不应补零；已提供的数值指标为 0 时会保留。状态、字符串和集合字段也可能因零值、空字符串或空集合而省略，不能仅凭缺失判断上游未提供。Int64 计数字段需保留整数精度。比例沿用上游原值，单位未明确时不要自行乘 100 或拼接百分号。

指标可用范围取决于内容类型和上游覆盖，不承诺所有字段同时存在。画像及互动明细缺失时不补全。统计可能延迟，日期范围不保证对每项指标同时生效。

##### Metrics

| 字段 | 类型 | 可选 | 说明 |
|---|---|---|---|
| Updated | String | 是 | 统计更新时间 |
| ViewCount | Int64 | 是 | 阅读量 |
| PlayCount | Int64 | 是 | 播放量 |
| UpvoteCount | Int64 | 是 | 赞同数 |
| CommentCount | Int64 | 是 | 评论数 |
| LikeCount | Int64 | 是 | 喜欢数 |
| CollectCount | Int64 | 是 | 收藏数 |
| ShareCount | Int64 | 是 | 分享数 |
| RepinCount | Int64 | 是 | 转发数 |
| PublishCount | Int64 | 是 | 发布内容数 |
| ClickRate | Float64 | 是 | 点击率 |
| ReadFinishedRate | Float64 | 是 | 阅读完成率 |
| PlayFinishedRate | Float64 | 是 | 播放完成率 |
| IncreasedUpvoteCount | Int64 | 是 | 新增赞同数 |
| DecreasedUpvoteCount | Int64 | 是 | 减少的赞同数 |
| IncreasedLikeCount | Int64 | 是 | 新增喜欢数 |
| DecreasedLikeCount | Int64 | 是 | 减少的喜欢数 |
| Yesterday | Metrics | 是 | 昨日指标，字段结构同 Metrics |
| Today | Metrics | 是 | 今日指标，字段结构同 Metrics |

##### AudienceProfileItem

| 字段 | 类型 | 可选 | 说明 |
|---|---|---|---|
| Name | String | 否 | 画像分类名称 |
| Ratio | Float64 | 否 | 该分类的画像占比 |
| Count | Int64 | 是 | 该分类对应数量；缺失时不补零 |

##### AudienceContentItem

| 字段 | 类型 | 可选 | 说明 |
|---|---|---|---|
| ContentType | String | 否 | 内容类型 |
| ContentToken | String | 否 | 内容标识，使用字符串保留精度 |
| Title | String | 否 | 内容标题 |
| FollowCount | Int64 | 否 | 该内容对应的关注数量 |

##### Audience

| 字段 | 类型 | 可选 | 说明 |
|---|---|---|---|
| Status | String | 是 | 画像数据状态 |
| Reason | String | 是 | 画像状态或数据缺失原因 |
| Source | Array<AudienceProfileItem> | 是 | 访问来源分布 |
| Activeness | Array<AudienceProfileItem> | 是 | 活跃程度分布 |
| ActiveTime | Array<AudienceProfileItem> | 是 | 活跃时间分布 |
| Content | Array<AudienceContentItem> | 是 | 画像关联的内容列表 |
| Gender | Array<AudienceProfileItem> | 是 | 性别分布 |
| Age | Array<AudienceProfileItem> | 是 | 年龄分布 |
| Interest | Array<AudienceProfileItem> | 是 | 兴趣分布 |
| Location | Array<AudienceProfileItem> | 是 | 地域分布 |
| OS | Array<AudienceProfileItem> | 是 | 操作系统分布 |

##### CreationCounts

| 字段 | 类型 | 可选 | 说明 |
|---|---|---|---|
| Answer | Int64 | 否 | 回答数量 |
| Article | Int64 | 否 | 文章数量 |
| Video | Int64 | 否 | 视频数量 |
| Follower | Int64 | 否 | 粉丝数量 |

##### Followers（FollowerSummary）

| 字段 | 类型 | 可选 | 说明 |
|---|---|---|---|
| Total | Int64 | 是 | 粉丝总数 |
| Yesterday | Int64 | 是 | 昨日粉丝净增数 |
| NewYesterday | Int64 | 是 | 昨日新增粉丝数 |
| CancelledYesterday | Int64 | 是 | 昨日取消关注数 |
| ActiveCount | Int64 | 是 | 活跃粉丝数 |
| ActiveRatio | String | 是 | 活跃粉丝占比 |

##### FollowerDaily

| 字段 | 类型 | 可选 | 说明 |
|---|---|---|---|
| Date | String | 否 | 统计日期 |
| NetIncrease | Int64 | 是 | 净增粉丝数 |
| NewCount | Int64 | 是 | 新增粉丝数 |
| UnfollowCount | Int64 | 是 | 取消关注数 |
| HomepageVisitorCount | Int64 | 是 | 主页访客数 |
| HomepageFollowCount | Int64 | 是 | 主页带来的关注数 |
| HomepageConversionRate | Float64 | 是 | 主页转粉率 |

##### FollowerPeriod

| 字段 | 类型 | 可选 | 说明 |
|---|---|---|---|
| Date | String | 否 | 周期统计对应日期 |
| NetIncrease7Days | Int64 | 是 | 7 日净增粉丝数 |
| NetIncrease14Days | Int64 | 是 | 14 日净增粉丝数 |
| NetIncrease30Days | Int64 | 是 | 30 日净增粉丝数 |
| NewCount7Days | Int64 | 是 | 7 日新增粉丝数 |
| NewCount14Days | Int64 | 是 | 14 日新增粉丝数 |
| NewCount30Days | Int64 | 是 | 30 日新增粉丝数 |
| UnfollowCount7Days | Int64 | 是 | 7 日取消关注数 |
| UnfollowCount14Days | Int64 | 是 | 14 日取消关注数 |
| UnfollowCount30Days | Int64 | 是 | 30 日取消关注数 |
| HomepageVisitorCount7Days | Int64 | 是 | 7 日主页访客数 |
| HomepageVisitorCount14Days | Int64 | 是 | 14 日主页访客数 |
| HomepageVisitorCount30Days | Int64 | 是 | 30 日主页访客数 |
| HomepageFollowCount7Days | Int64 | 是 | 7 日主页带来的关注数 |
| HomepageFollowCount14Days | Int64 | 是 | 14 日主页带来的关注数 |
| HomepageFollowCount30Days | Int64 | 是 | 30 日主页带来的关注数 |
| HomepageConversionRate7Days | Float64 | 是 | 7 日主页转粉率 |
| HomepageConversionRate14Days | Float64 | 是 | 14 日主页转粉率 |
| HomepageConversionRate30Days | Float64 | 是 | 30 日主页转粉率 |

##### FollowerDetails

| 字段 | 类型 | 可选 | 说明 |
|---|---|---|---|
| Daily | Array<FollowerDaily> | 是 | 粉丝数据日序列，每项结构见 FollowerDaily |
| Today | FollowerDaily | 是 | 上游提供的当日粉丝数据；实际统计日期以 Date 为准 |
| Period | FollowerPeriod | 是 | 7 日、14 日、30 日周期粉丝数据 |

##### FollowerCreatorItem

| 字段 | 类型 | 可选 | 说明 |
|---|---|---|---|
| Avatar | String | 否 | 头像地址 |
| MemberToken | String | 否 | 用户 URL Token |
| Name | String | 否 | 用户名称 |
| FollowCount | Int64 | 否 | 该用户对应的关注数量 |

##### FollowerInteractions

| 字段 | 类型 | 可选 | 说明 |
|---|---|---|---|
| Status | Int32 | 否 | 互动数据状态 |
| Creators | Array<FollowerCreatorItem> | 是 | 互动关联的创作者列表 |
| Content | Array<AudienceContentItem> | 是 | 互动关联的内容列表 |

##### FollowerProfile

| 字段 | 类型 | 可选 | 说明 |
|---|---|---|---|
| Status | Int32 | 是 | 粉丝画像状态；值为 0 时省略，缺失不代表异常 |
| Reason | String | 是 | 画像状态或数据缺失原因 |
| Audience | Audience | 是 | 粉丝受众画像，字段见 Audience |
| Interactions | FollowerInteractions | 是 | 粉丝互动明细，字段见 FollowerInteractions |

#### 响应示例

以下为结构示例，仅展示部分字段；示例数值不代表实际账号数据。

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "ContentType": "all",
    "Metrics": {
      "Updated": "2026-09-08 12:00:00",
      "ViewCount": 100,
      "UpvoteCount": 10,
      "Yesterday": {
        "ViewCount": 20
      }
    },
    "Followers": {
      "Total": 50,
      "Yesterday": 2,
      "NewYesterday": 3,
      "CancelledYesterday": 1
    }
  }
}
```

#### 鉴权、额度和错误

仅支持当前 Access Secret 所属账号。请求 Header 为 `Authorization: Bearer <your_access_secret>`、`X-Request-Timestamp: <unix_seconds>`；不接受 OAuth 身份切换。服务端从凭证解析本人身份，不能通过参数指定他人。

本接口与本人全文、评论、单篇统计共用“创作能力”额度，默认每个租户每个自然日共计 500 次，未实名等低额度用户为 10 次。实际额度以 [额度查询](https://developer.zhihu.com/docs?key=quota) 为准。问题推荐和回答摘要共用独立的“问题发现”额度。

成功响应包含 `Code`、`Message` 和 `Data`。

##### 错误码

| Code | 说明 |
|---|---|
| `0` | 请求成功 |
| `10001` | 参数错误或内容不可用 |
| `20001` | 鉴权或授权失败 |
| `30001` | 调用频率、并发或当日额度超限 |
| `30002` | 额外配置的成功次数额度耗尽 |
| `30003` | 请求被风控拒绝 |
| `90001` | 服务内部错误 |

### 7.4 单篇创作数据 API

> **速查**
> - 端点：`GET https://developer.zhihu.com/api/v1/user/creator_content_stats`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`
> - 额度组：`creator`
> - 备注：`ContentUrl` 必填；日期成对提供或同时省略，省略时用默认统计范围。

#### 接口说明

获取当前 Access Secret 所属用户自己创作的单篇内容数据，包括阅读、互动、转粉和可用的受众画像。

| 说明 | 值 |
| :- | :- |
| HTTP URL | https://developer.zhihu.com/api/v1/user/creator_content_stats |
| HTTP Method | GET |

仅支持本人已发布的内容。草稿、未发布或其他不可用状态的内容不在支持范围内。

#### 请求参数

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| ContentUrl | String | 是 | 当前用户创作的回答、文章、想法或视频链接 |
| StartDate | String | 否 | 开始日期，格式 `YYYY-MM-DD`，需与 EndDate 同时提供 |
| EndDate | String | 否 | 结束日期，格式 `YYYY-MM-DD`，不得早于 StartDate |

成功响应的 `Data.Items` 包含内容标识、标题、`Metrics` 和 `Audience`。链接无效、内容不存在或作者不属于当前用户时返回参数错误。

#### 响应字段

仅返回与已核验本人归属目标一致的数据。`Data.Items` 没有统计数据时可为空数组，不等同于各指标均为零。

| 字段 | 类型 | 可选 | 说明 |
|---|---|---|---|
| Items | Array | 否 | 单篇内容统计条目列表 |
| Items[].ContentType | String | 否 | 内容类型：answer、article、pin 或 zvideo |
| Items[].ContentToken | String | 否 | 内容标识，保留字符串精度 |
| Items[].Url | String | 否 | 内容链接 |
| Items[].Title | String | 是 | 内容标题，空标题省略 |
| Items[].Metrics | Object | 是 | 内容指标，字段见 Metrics |
| Items[].Audience | Object | 是 | 受众画像，字段见 Audience |

日期必须成对提供或同时省略；省略时使用服务默认统计范围，不承诺固定天数。

##### 字段阅读说明

JSON 字段名区分大小写。可选数值指标未返回时不应补零；已提供的数值指标为 0 时会保留。状态、字符串和集合字段也可能因零值、空字符串或空集合而省略，不能仅凭缺失判断上游未提供。Int64 计数字段需保留整数精度。比例沿用上游原值，单位未明确时不要自行乘 100 或拼接百分号。

指标可用范围取决于内容类型和上游覆盖，不承诺所有字段同时存在。画像及互动明细缺失时不补全。统计可能延迟，日期范围不保证对每项指标同时生效。

##### Metrics

| 字段 | 类型 | 可选 | 说明 |
|---|---|---|---|
| Date | String | 是 | 统计日期 |
| ViewCount | Int64 | 是 | 阅读量 |
| PlayCount | Int64 | 是 | 播放量 |
| UpvoteCount | Int64 | 是 | 赞同数 |
| CommentCount | Int64 | 是 | 评论数 |
| LikeCount | Int64 | 是 | 喜欢数 |
| CollectCount | Int64 | 是 | 收藏数 |
| ShareCount | Int64 | 是 | 分享数 |
| RepinCount | Int64 | 是 | 转发数 |
| PublishCount | Int64 | 是 | 发布内容数 |
| ClickRate | Float64 | 是 | 点击率 |
| ReadFinishedRate | Float64 | 是 | 阅读完成率 |
| PlayFinishedRate | Float64 | 是 | 播放完成率 |
| PageShowUV | Int64 | 是 | 内容曝光用户数（UV） |
| NewFollowerCount | Int64 | 是 | 新增关注用户数 |
| FollowerConversionRate | Float64 | 是 | 转粉率 |
| PositiveInteractionRate | String | 是 | 正向互动率 |
| FollowerGain | Int64 | 是 | 内容带来的转粉数量 |
| IncreasedUpvoteCount | Int64 | 是 | 新增赞同数 |
| DecreasedUpvoteCount | Int64 | 是 | 减少的赞同数 |
| IncreasedLikeCount | Int64 | 是 | 新增喜欢数 |
| DecreasedLikeCount | Int64 | 是 | 减少的喜欢数 |
| UpvoteCount7Days | Int64 | 是 | 7 日赞同数 |
| Yesterday | Metrics | 是 | 昨日指标，字段结构同 Metrics |
| Today | Metrics | 是 | 今日指标，字段结构同 Metrics |

##### AudienceProfileItem

| 字段 | 类型 | 可选 | 说明 |
|---|---|---|---|
| Name | String | 否 | 画像分类名称 |
| Ratio | Float64 | 否 | 该分类的画像占比 |
| Count | Int64 | 是 | 该分类对应数量；缺失时不补零 |

##### AudienceContentItem

| 字段 | 类型 | 可选 | 说明 |
|---|---|---|---|
| ContentType | String | 否 | 内容类型 |
| ContentToken | String | 否 | 内容标识，使用字符串保留精度 |
| Title | String | 否 | 内容标题 |
| FollowCount | Int64 | 否 | 该内容对应的关注数量 |

##### Audience

| 字段 | 类型 | 可选 | 说明 |
|---|---|---|---|
| Status | String | 是 | 画像数据状态 |
| Reason | String | 是 | 画像状态或数据缺失原因 |
| Source | Array<AudienceProfileItem> | 是 | 访问来源分布 |
| Activeness | Array<AudienceProfileItem> | 是 | 活跃程度分布 |
| ActiveTime | Array<AudienceProfileItem> | 是 | 活跃时间分布 |
| Content | Array<AudienceContentItem> | 是 | 画像关联的内容列表 |
| Gender | Array<AudienceProfileItem> | 是 | 性别分布 |
| Age | Array<AudienceProfileItem> | 是 | 年龄分布 |
| Interest | Array<AudienceProfileItem> | 是 | 兴趣分布 |
| Location | Array<AudienceProfileItem> | 是 | 地域分布 |
| OS | Array<AudienceProfileItem> | 是 | 操作系统分布 |

#### 响应示例

以下为结构示例，仅展示部分字段；示例数值不代表实际账号数据。

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "Items": [
      {
        "ContentType": "article",
        "ContentToken": "123",
        "Url": "https://zhuanlan.zhihu.com/p/123",
        "Title": "示例文章",
        "Metrics": {
          "Date": "2026-09-08",
          "ViewCount": 100,
          "UpvoteCount": 10
        }
      }
    ]
  }
}
```

#### 鉴权、额度和错误

仅支持当前 Access Secret 所属账号。请求 Header 为 `Authorization: Bearer <your_access_secret>`、`X-Request-Timestamp: <unix_seconds>`；不接受 OAuth 身份切换。服务端从凭证解析本人身份，不能通过参数指定他人。

本接口与本人全文、评论、账号统计共用“创作能力”额度，默认每个租户每个自然日共计 500 次，未实名等低额度用户为 10 次。实际额度以 [额度查询](https://developer.zhihu.com/docs?key=quota) 为准。问题推荐和回答摘要共用独立的“问题发现”额度。

成功响应包含 `Code`、`Message` 和 `Data`。

##### 错误码

| Code | 说明 |
|---|---|
| `0` | 请求成功 |
| `10001` | 参数错误或内容不可用 |
| `20001` | 鉴权或授权失败 |
| `30001` | 调用频率、并发或当日额度超限 |
| `30002` | 额外配置的成功次数额度耗尽 |
| `30003` | 请求被风控拒绝 |
| `90001` | 服务内部错误 |

---

## 8. 知识库

把自有文档上传为知识库，再按语义检索。首次使用需先在 <https://zhida.zhihu.com/repositories/square> 初始化知识库。四个接口共用“知识库”额度。

### 8.1 知识库列表 API

> **速查**
> - 端点：`GET https://developer.zhihu.com/api/v1/knowledge/bases`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`
> - 额度组：`knowledge`
> - 备注：`Scope` 可选 `all` / `created` / `subscribed`；首次使用先在 zhida 知识库广场初始化。

首次使用请先登录直答知识库完成初始化 https://zhida.zhihu.com/repositories/square

#### 接口说明

获取当前用户创建或订阅的知识库。

#### 接口信息

| 说明 | 值 |
| - | - |
| HTTP URL | `https://developer.zhihu.com/api/v1/knowledge/bases` |
| HTTP Method | `GET` |
| API ID | `knowledge_bases` |

#### 请求参数

##### Header

- `Authorization`：`Bearer <your_access_secret>`
- `X-Request-Timestamp`：秒级 Unix 时间戳

##### Query

| 名称 | 类型 | 必填 | 默认值 | 说明 |
| :- | :- | :- | :- | :- |
| `Scope` | String | 否 | `all` | `all`、`created` 或 `subscribed` |

#### 响应参数

`Data`：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| `Items` | Array[KnowledgeBase] | 是 | 符合条件的全部知识库 |

`KnowledgeBase`：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| `KnowledgeBaseID` | String | 是 | 知识库 ID |
| `Name` | String | 是 | 知识库名称 |
| `Description` | String | 否 | 知识库描述 |
| `Relation` | String | 是 | 当前用户与知识库的关系：`created`、`subscribed` 或 `both` |
| `IsDefault` | Boolean | 是 | 是否为当前用户的默认知识库 |
| `Visibility` | String | 是 | 可见性：`private` 或 `public` |
| `ContentCount` | Int64 | 是 | 内容数量 |
| `UpdatedAt` | Int64 | 是 | 秒级更新时间戳 |

响应示例：

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "Items": [
      {
        "KnowledgeBaseID": "7526139256098382426",
        "Name": "产品资料",
        "Description": "产品相关文档",
        "Relation": "created",
        "IsDefault": false,
        "Visibility": "private",
        "ContentCount": 12,
        "UpdatedAt": 1785902400
      }
    ]
  }
}
```

#### 错误码说明

| 错误码 | 说明 |
| - | - |
| `0` | 成功 |
| `10001` | 请求参数错误 |
| `20001` | 鉴权失败或无访问权限 |
| `30001` | 频率限制 |
| `90001` | 请求失败 |

#### Curl 示例

```bash
curl -G 'https://developer.zhihu.com/api/v1/knowledge/bases' \
  --data-urlencode 'Scope=all' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

### 8.2 知识库内容列表 API

> **速查**
> - 端点：`GET https://developer.zhihu.com/api/v1/knowledge/bases/{KnowledgeBaseID}/items`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`
> - 额度组：`knowledge`
> - 备注：`KnowledgeBaseID` 是路径参数；用 `HasMore` / `NextCursor` 翻页。

首次使用请先登录直答知识库完成初始化 https://zhida.zhihu.com/repositories/square

#### 接口说明

分页获取指定知识库中的内容。

#### 接口信息

| 说明 | 值 |
| - | - |
| HTTP URL | `https://developer.zhihu.com/api/v1/knowledge/bases/{KnowledgeBaseID}/items` |
| HTTP Method | `GET` |
| API ID | `knowledge_base_items` |

#### 请求参数

##### Header

- `Authorization`：`Bearer <your_access_secret>`
- `X-Request-Timestamp`：秒级 Unix 时间戳

##### Path

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| `KnowledgeBaseID` | String | 是 | 知识库 ID |

##### Query

| 名称 | 类型 | 必填 | 默认值 | 说明 |
| :- | :- | :- | :- | :- |
| `Cursor` | String | 否 | 空 | 上一页返回的不透明游标；调用方不要解析或修改 |
| `Limit` | Int32 | 否 | `20` | 每页数量，范围 `1..20` |

#### 响应参数

`Data`：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| `Items` | Array[KnowledgeItem] | 是 | 本页内容项 |
| `Total` | Int64 | 是 | 当前条件下的内容总数 |
| `HasMore` | Boolean | 是 | 是否还有下一页 |
| `NextCursor` | String | 否 | `HasMore=true` 时用于请求下一页 |

`KnowledgeItem`：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| `RecallContentID` | String | 是 | 内容 ID，可能为空 |
| `ContentType` | String | 是 | `unknown`、`file`、`answer` 或 `article` |
| `Title` | String | 是 | 文件名 |
| `Abstract` | String | 否 | 摘要 |
| `CreatedAt` | Int64 | 否 | 秒级创建时间戳 |
| `UpdatedAt` | Int64 | 否 | 秒级更新时间戳 |
| `OriginUrl` | String | 否 | 原始来源地址；回答和文章为原文地址，文件等其他类型为源文件下载地址 |

请以 `HasMore` 判断是否继续分页，不要根据本页条数推断是否结束。

响应示例：

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "Items": [
      {
        "RecallContentID": "MTAwMjMwMDAwNzUxODUxMDI0Nnw6fFpISV9EQV9VU0VSX1VQTE9BRA==",
        "ContentType": "file",
        "Title": "产品资料.pdf",
        "Abstract": "文档摘要",
        "CreatedAt": 1785900000,
        "UpdatedAt": 1785902400,
        "OriginUrl": "https://assets2.zhihu.com/example/product.pdf"
      }
    ],
    "Total": 12,
    "HasMore": true,
    "NextCursor": "next-cursor"
  }
}
```

#### 错误码说明

| 错误码 | 说明 |
| - | - |
| `0` | 成功 |
| `10001` | 请求参数错误 |
| `20001` | 鉴权失败或无访问权限 |
| `30001` | 频率限制 |
| `40004` | 知识库不存在 |
| `90001` | 请求失败 |

#### Curl 示例

```bash
curl -G 'https://developer.zhihu.com/api/v1/knowledge/bases/7526139256098382426/items' \
  --data-urlencode 'Limit=20' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

### 8.3 知识库文件上传 API

> **速查**
> - 端点：`POST https://developer.zhihu.com/api/v1/knowledge/files`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`
> - 额度组：`knowledge`
> - 备注：`multipart/form-data`；单文件 ≤ 100MB；不传 `KnowledgeBaseID` 时进默认知识库；不要手工设置 boundary。

首次使用请先登录直答知识库完成初始化 https://zhida.zhihu.com/repositories/square

#### 接口说明

上传文件并同步完成解析和知识库挂载。不指定知识库时，文件会进入当前用户的默认知识库。

#### 接口信息

| 说明 | 值 |
| - | - |
| HTTP URL | `https://developer.zhihu.com/api/v1/knowledge/files` |
| HTTP Method | `POST` |
| Content-Type | `multipart/form-data` |
| API ID | `knowledge_file_upload` |

#### 请求参数

##### Header

- `Authorization`：`Bearer <your_access_secret>`
- `X-Request-Timestamp`：秒级 Unix 时间戳

不要手工设置带 boundary 的 `Content-Type`；使用 curl `-F` 时会自动生成正确的 multipart Header。

##### Form

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| `File` | File | 是 | 文件内容不能为空，单文件最大 `100 MB` |
| `KnowledgeBaseID` | String | 否 | 目标知识库 ID；不传时使用当前用户的默认知识库 |

支持的扩展名：

```text
pdf, md, txt, ppt, pptx, xlsx, xls, docx, doc,
webp, png, jpg, mobi, epub, csv, azw3
```

扩展名判断忽略大小写。文件名必须是合法 UTF-8，不能包含 NUL、换行或其他控制字符；清理路径和首尾空白后的文件名不能超过 255 个 UTF-8 字节。

#### 响应参数

`Data`：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| `KnowledgeBaseID` | String | 是 | 文件实际进入的知识库 ID |
| `RecallContentID` | String | 是 | 内容 ID |
| `FileName` | String | 是 | 清理后的原始文件名 |
| `FileSize` | Int64 | 是 | 文件大小，单位为字节 |
| `Title` | String | 否 | 内容标题 |
| `Abstract` | String | 否 | 内容摘要 |
| `OriginUrl` | String | 否 | 源文件下载地址 |

响应示例：

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "KnowledgeBaseID": "7526139256098382426",
    "RecallContentID": "recall-content-id",
    "FileName": "产品资料.pdf",
    "FileSize": 1048576,
    "Title": "产品资料",
    "Abstract": "文档主要介绍产品能力",
    "OriginUrl": "https://assets2.zhihu.com/example/product.pdf"
  }
}
```

该接口是同步接口，较大文件可能需要较长时间。调用方取消请求不代表上传和解析一定同步取消，请不要对超时或未知结果自动重试。相同文件仅在前一次仍处于同步处理阶段时被拦截；前一次进入终态后可再次上传。

#### 错误码说明

| 错误码 | 说明 |
| - | - |
| `0` | 成功 |
| `10001` | 文件、文件名、格式、大小或其他请求参数不合法 |
| `20001` | 鉴权失败或无权向目标知识库上传 |
| `30001` | 频率限制 |
| `40004` | 知识库不存在 |
| `40005` | 相同文件正在处理中 |
| `40006` | 文件解析失败 |
| `90001` | 请求失败 |

#### Curl 示例

上传到指定知识库：

```bash
curl 'https://developer.zhihu.com/api/v1/knowledge/files' \
  -F 'File=@./document.pdf' \
  -F 'KnowledgeBaseID=7526139256098382426' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

上传到默认知识库时省略 `KnowledgeBaseID`：

```bash
curl 'https://developer.zhihu.com/api/v1/knowledge/files' \
  -F 'File=@./document.pdf' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

### 8.4 知识库检索 API

> **速查**
> - 端点：`POST https://developer.zhihu.com/api/v1/knowledge/search`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`
> - 额度组：`knowledge`
> - 备注：`KnowledgeBaseIDs` 与 `RecallScopes` 至少一个非空；`Limit` 范围 1–10。

首次使用请先登录直答知识库完成初始化 https://zhida.zhihu.com/repositories/square

#### 接口说明

使用 RAG 从指定知识库或召回范围中检索相关文档片段。

#### 接口信息

| 说明 | 值 |
| - | - |
| HTTP URL | `https://developer.zhihu.com/api/v1/knowledge/search` |
| HTTP Method | `POST` |
| Content-Type | `application/json` |
| API ID | `knowledge_search` |

#### 请求参数

##### Header

- `Authorization`：`Bearer <your_access_secret>`
- `X-Request-Timestamp`：秒级 Unix 时间戳
- `Content-Type`：`application/json`

##### JSON Body

| 名称 | 类型 | 必填 | 默认值 | 说明 |
| :- | :- | :- | :- | :- |
| `Query` | String | 是 | - | 检索问题，去除首尾空白后不能为空 |
| `KnowledgeBaseIDs` | Array[String] | 条件必填 | `[]` | 指定知识库 ID 列表 |
| `RecallScopes` | Array[String] | 条件必填 | `[]` | `personal`、`subscription`、`public` |
| `Limit` | Int32 | 否 | `10` | 返回文档数量，范围 `1..10` |

`KnowledgeBaseIDs` 和 `RecallScopes` 至少有一个非空，也可以同时传入；同时传入时搜索范围取二者并集。

请求示例：

```json
{
  "Query": "产品的退款规则是什么？",
  "KnowledgeBaseIDs": ["7526139256098382426"],
  "RecallScopes": ["personal", "subscription"],
  "Limit": 10
}
```

#### 响应参数

`Data`：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| `Items` | Array[SearchItem] | 是 | 按相关性返回的文档结果 |

`SearchItem`：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| `Content` | Array[String] | 是 | 同一文档命中的有序正文片段列表 |
| `KnowledgeBaseID` | String | 是 | 所属知识库 ID |
| `DocName` | String | 是 | 文档名称 |
| `RecallContentID` | String | 否 | 内容 ID |
| `OriginUrl` | String | 否 | 原始来源地址；回答和文章为原文地址，文件等其他类型为源文件下载地址 |

`Limit` 按文档结果数计算，不按 `Content` 中的片段数计算。

响应示例：

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "Items": [
      {
        "Content": [
          "退款申请需要在购买后七天内提交。",
          "退款到账通常需要三个工作日。"
        ],
        "KnowledgeBaseID": "7526139256098382426",
        "DocName": "退款规则",
        "RecallContentID": "MTAwMjMwMDAwNzUxODUxMDI0Nnw6fFpISV9EQV9VU0VSX1VQTE9BRA==",
        "OriginUrl": "https://assets2.zhihu.com/example/refund.md"
      }
    ]
  }
}
```

#### 错误码说明

| 错误码 | 说明 |
| - | - |
| `0` | 成功 |
| `10001` | 请求参数错误 |
| `20001` | 鉴权失败或无访问权限 |
| `30001` | 频率限制 |
| `50002` | 检索失败，请稍后重试 |
| `90001` | 请求失败 |

#### Curl 示例

```bash
curl 'https://developer.zhihu.com/api/v1/knowledge/search' \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)" \
  --data '{
    "Query": "产品的退款规则是什么？",
    "KnowledgeBaseIDs": ["7526139256098382426"],
    "RecallScopes": ["personal"],
    "Limit": 10
  }'
```

---

## 9. 小工具

两个异步任务型能力：PDF 解析把文件转成结构化正文，PPT 生成按主题产出演示文稿。流程都是“提交 → 拿 task_id → 轮询 → 下载”，两者共用“小工具”额度。

### 9.1 PDF 解析 API

> **速查**
> - 端点 1：`POST https://developer.zhihu.com/resources/v1/files`
> - 端点 2：`POST https://developer.zhihu.com/api/v1/pdf-parse/tasks`
> - 端点 3：`GET https://developer.zhihu.com/api/v1/pdf-parse/tasks/{task_id}`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`
> - 额度组：`tools`
> - 备注：三步：上传文件拿 `file_id` → 创建任务 → 轮询；`result.url` 会过期。

#### 接口说明

该接口用于异步解析 PDF 文件。调用方先上传 PDF 文件获取 `file_id`，再使用 `file_id` 创建解析任务。任务创建后可通过查询接口轮询任务状态，任务成功后返回结果下载链接。

#### 调用流程

1. 上传 PDF 文件，获取 `file_id`。
2. 使用 `file_id` 创建 PDF 解析任务，获取 `task_id`。
3. 使用 `task_id` 轮询任务状态。
4. 当 `task_status=succeeded` 时，从 `result.url` 下载解析结果。

#### 鉴权

Header：

- `Authorization: Bearer <your_access_secret>`
- `X-Request-Timestamp: <unix_seconds>`

说明：

- `X-Request-Timestamp` 为 Unix 秒级时间戳。
- 创建任务接口支持可选 Header：`Idempotency-Key`。同一个 `Idempotency-Key` 配合同一个请求参数重复调用时，会返回同一个 `task_id`。

#### 1. 上传文件

##### 接口信息

| 说明 | 值 |
| :- | :- |
| HTTP URL | `https://developer.zhihu.com/resources/v1/files` |
| HTTP Method | `POST` |
| 请求类型 | `multipart/form-data` |
| 响应类型 | `application/json` |

##### 请求参数

Form：

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| `file` | File | 是 | PDF 文件，最大 100MB |

当前仅支持上传 PDF 文件。

##### 响应示例

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "file_id": "file_00000000fb987230beba394fd8279daf"
  }
}
```

说明：

- `file_id` 是文件资源 ID，用于创建 PDF 解析任务。
- 上传后的文件需在 24 小时内用于创建任务。
- 上传不消耗小工具免费额度；上传接口另有按租户计算的日请求限流，普通用户默认 10 次，低额度用户默认 2 次。达到上限时返回限流错误。

##### Curl 示例

```bash
curl -X POST 'https://developer.zhihu.com/resources/v1/files' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)" \
  -F 'file=@/path/to/example.pdf;type=application/pdf'
```

#### 2. 创建 PDF 解析任务

##### 接口信息

| 说明 | 值 |
| :- | :- |
| HTTP URL | `https://developer.zhihu.com/api/v1/pdf-parse/tasks` |
| HTTP Method | `POST` |
| 请求类型 | `application/json` |
| 响应类型 | `application/json` |

##### 请求参数

Body：

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| `file_id` | String | 是 | 上传文件接口返回的文件资源 ID |

##### 请求示例

```json
{
  "file_id": "file_00000000fb987230beba394fd8279daf"
}
```

##### 响应参数

Data：

| 名称 | 类型 | 是否必返 | 说明 |
| :- | :- | :- | :- |
| `task_id` | String | 是 | PDF 解析任务 ID |
| `task_status` | String | 是 | 任务状态，初始通常为 `pending` |

##### 响应示例

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "task_id": "pdf_39b0e572b738a5ce8c5be600f9cf7b91",
    "task_status": "pending"
  }
}
```

如果命中幂等重放，响应 Header 会包含：

```text
Idempotent-Replayed: true
```

PDF 解析与 PPT 生成共用小工具日额度，不分别计算：普通用户每天 10 次，低额度用户每天 2 次。任务成功时计入 1 次，失败或查询任务状态不消耗额度。

##### Curl 示例

```bash
curl -X POST 'https://developer.zhihu.com/api/v1/pdf-parse/tasks' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: pdf-request-001' \
  -d '{"file_id":"file_00000000fb987230beba394fd8279daf"}'
```

#### 3. 查询 PDF 解析任务

##### 接口信息

| 说明 | 值 |
| :- | :- |
| HTTP URL | `https://developer.zhihu.com/api/v1/pdf-parse/tasks/{task_id}` |
| HTTP Method | `GET` |
| 响应类型 | `application/json` |

##### Path 参数

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| `task_id` | String | 是 | 创建任务接口返回的任务 ID |

##### 响应参数

Data：

| 名称 | 类型 | 是否必返 | 说明 |
| :- | :- | :- | :- |
| `task_id` | String | 是 | PDF 解析任务 ID |
| `task_status` | String | 是 | 任务状态 |
| `progress` | Number | 是 | 任务进度，范围 0 到 1 |
| `result` | Object or Null | 是 | 任务成功后返回结果信息，未完成或失败时为 `null` |
| `error` | Object or Null | 是 | 任务失败时返回错误信息，未失败时为 `null` |

`task_status` 取值：

| 值 | 说明 |
| :- | :- |
| `pending` | 任务已创建，等待处理 |
| `running` | 任务处理中 |
| `succeeded` | 任务已成功 |
| `failed` | 任务失败 |

Result：

| 名称 | 类型 | 是否必返 | 说明 |
| :- | :- | :- | :- |
| `url` | String | 是 | 解析结果下载链接 |
| `summary` | String | 否 | PDF 摘要，可能为空 |
| `expires_at_ms` | Int64 | 是 | 下载链接过期时间，毫秒级时间戳 |

Error：

| 名称 | 类型 | 是否必返 | 说明 |
| :- | :- | :- | :- |
| `code` | String | 是 | 错误码 |
| `message` | String | 是 | 错误信息 |

##### 处理中响应示例

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "task_id": "pdf_39b0e572b738a5ce8c5be600f9cf7b91",
    "task_status": "running",
    "progress": 0.35,
    "result": null,
    "error": null
  }
}
```

##### 成功响应示例

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "task_id": "pdf_39b0e572b738a5ce8c5be600f9cf7b91",
    "task_status": "succeeded",
    "progress": 1,
    "result": {
      "url": "https://zhihu-openapi.bj.bcebos.com/...?authorization=...",
      "summary": "这是一份关于开放平台能力介绍的 PDF。",
      "expires_at_ms": 1782800000000
    },
    "error": null
  }
}
```

##### 解析结果文件

访问 `result.url` 下载得到 JSON 格式的 PDF 解析结果。结构示例：

```json
{
  "schema_version": "v1",
  "pages": [
    {
      "page": 0,
      "blocks": [
        {
          "type": "text",
          "box": [0.17, 0.30, 0.82, 0.44],
          "content": "这是一段从 PDF 中解析出的正文。"
        },
        {
          "type": "figure",
          "box": [0.10, 0.55, 0.90, 0.78],
          "content": "",
          "image": {
            "media_type": "image/jpeg",
            "data": "/9j/4AAQSkZJRgABAQ..."
          }
        }
      ]
    }
  ]
}
```

字段说明：

| 名称 | 类型 | 说明 |
| :- | :- | :- |
| `schema_version` | String | 结果结构版本，当前为 `v1` |
| `pages` | Array | 按页组织的解析结果 |
| `pages[].page` | Integer | 页码，从 `0` 开始 |
| `pages[].blocks` | Array | 当前页解析出的内容块 |
| `blocks[].type` | String | 内容块类型，如 `title`、`text`、`formula`、`figure` |
| `blocks[].box` | Number Array | 内容块坐标，格式为 `[x1, y1, x2, y2]` |
| `blocks[].content` | String | 文本内容；图片块没有文本时为空字符串 |
| `blocks[].image` | Object | 图片信息，仅图片块可能返回 |
| `blocks[].image.media_type` | String | 图片 MIME 类型，如 `image/jpeg`、`image/png` |
| `blocks[].image.data` | String | 纯 Base64 图片数据，不包含 `data:image/...;base64,` 前缀 |

调用方应兼容未知的 `type` 和后续新增字段。普通文本块不返回 `image`。

##### 失败响应示例

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "task_id": "pdf_39b0e572b738a5ce8c5be600f9cf7b91",
    "task_status": "failed",
    "progress": 0,
    "result": null,
    "error": {
      "code": "parse_failed",
      "message": "PDF parse failed"
    }
  }
}
```

##### Curl 示例

```bash
curl 'https://developer.zhihu.com/api/v1/pdf-parse/tasks/pdf_39b0e572b738a5ce8c5be600f9cf7b91' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

#### 错误响应

```json
{
  "Code": 10001,
  "Message": "file_id is invalid",
  "Data": null
}
```

常见错误：

| Code | 说明 |
| :- | :- |
| `10001` | 请求参数错误 |
| `20001` | 鉴权失败或无权限访问 |
| `30001` | 请求过于频繁 |
| `30002` | 额度不足 |
| `40001` | 幂等键与请求参数冲突 |
| `40002` | 文件不存在、已过期或不可访问 |
| `40003` | 活跃任务数超限，请等待已有任务完成后再提交 |
| `90001` | 服务内部错误 |

#### 注意事项

1. 当前仅支持 PDF 文件解析。
2. 文件大小最大 100MB。
3. 查询接口返回的下载链接有效期较短；如果链接过期，重新查询任务可获得新的下载链接。
4. 不要把同一个 `Idempotency-Key` 用于不同请求参数。

### 9.2 PPT 生成 API

> **速查**
> - 端点 1：`POST https://developer.zhihu.com/api/v1/ppt-generation/tasks`
> - 端点 2：`GET https://developer.zhihu.com/api/v1/ppt-generation/tasks/{task_id}`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`
> - 额度组：`tools`
> - 备注：两步：创建任务 → 轮询；`succeeded` 后从 `result.url` 下载。

#### 接口说明

该接口用于根据知乎回答或文章链接异步生成 PPT。调用方创建任务后可通过查询接口轮询任务状态，任务成功后返回 PPTX 文件下载链接。

#### 调用流程

1. 提交知乎回答或文章链接，创建 PPT 生成任务。
2. 获取 `task_id`。
3. 使用 `task_id` 轮询任务状态。
4. 当 `task_status=succeeded` 时，从 `result.url` 下载 PPTX 文件。

#### 鉴权

Header：

- `Authorization: Bearer <your_access_secret>`
- `X-Request-Timestamp: <unix_seconds>`

说明：

- `X-Request-Timestamp` 为 Unix 秒级时间戳。
- 创建任务接口支持可选 Header：`Idempotency-Key`。同一个 `Idempotency-Key` 配合同一个请求参数重复调用时，会返回同一个 `task_id`。

#### 1. 创建 PPT 生成任务

##### 接口信息

| 说明 | 值 |
| :- | :- |
| HTTP URL | `https://developer.zhihu.com/api/v1/ppt-generation/tasks` |
| HTTP Method | `POST` |
| 请求类型 | `application/json` |
| 响应类型 | `application/json` |

##### 请求参数

Body：

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| `resource_url` | String | 是 | 知乎回答或文章链接 |
| `num_pages` | Int32 | 是 | 期望生成页数，范围 6 到 21 |

`resource_url` 当前支持：

- `https://www.zhihu.com/question/{question_id}/answer/{answer_id}`
- `https://www.zhihu.com/answer/{answer_id}`
- `https://zhuanlan.zhihu.com/p/{article_id}`

##### 请求示例

```json
{
  "resource_url": "https://www.zhihu.com/question/1892249263213356127/answer/2021688002292752412",
  "num_pages": 12
}
```

##### 响应参数

Data：

| 名称 | 类型 | 是否必返 | 说明 |
| :- | :- | :- | :- |
| `task_id` | String | 是 | PPT 生成任务 ID |
| `task_status` | String | 是 | 任务状态，初始通常为 `pending` |

##### 响应示例

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "task_id": "ppt_39b0e572b738a5ce8c5be600f9cf7b91",
    "task_status": "pending"
  }
}
```

如果命中幂等重放，响应 Header 会包含：

```text
Idempotent-Replayed: true
```

PPT 生成与 PDF 解析共用小工具日额度，不分别计算：普通用户每天 10 次，低额度用户每天 2 次。任务成功时计入 1 次，失败或查询任务状态不消耗额度。

##### Curl 示例

```bash
curl -X POST 'https://developer.zhihu.com/api/v1/ppt-generation/tasks' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: ppt-request-001' \
  -d '{
    "resource_url": "https://www.zhihu.com/question/1892249263213356127/answer/2021688002292752412",
    "num_pages": 12
  }'
```

#### 2. 查询 PPT 生成任务

##### 接口信息

| 说明 | 值 |
| :- | :- |
| HTTP URL | `https://developer.zhihu.com/api/v1/ppt-generation/tasks/{task_id}` |
| HTTP Method | `GET` |
| 响应类型 | `application/json` |

##### Path 参数

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| `task_id` | String | 是 | 创建任务接口返回的任务 ID |

##### 响应参数

Data：

| 名称 | 类型 | 是否必返 | 说明 |
| :- | :- | :- | :- |
| `task_id` | String | 是 | PPT 生成任务 ID |
| `task_status` | String | 是 | 任务状态 |
| `progress` | Number | 是 | 任务进度，范围 0 到 1 |
| `result` | Object or Null | 是 | 任务成功后返回结果信息，未完成或失败时为 `null` |
| `error` | Object or Null | 是 | 任务失败时返回错误信息，未失败时为 `null` |

`task_status` 取值：

| 值 | 说明 |
| :- | :- |
| `pending` | 任务已创建，等待处理 |
| `running` | 任务处理中 |
| `succeeded` | 任务已成功 |
| `failed` | 任务失败 |

Result：

| 名称 | 类型 | 是否必返 | 说明 |
| :- | :- | :- | :- |
| `url` | String | 是 | PPTX 文件下载链接 |
| `expires_at_ms` | Int64 | 是 | 下载链接过期时间，毫秒级时间戳 |

Error：

| 名称 | 类型 | 是否必返 | 说明 |
| :- | :- | :- | :- |
| `code` | String | 是 | 错误码 |
| `message` | String | 是 | 错误信息 |

##### 处理中响应示例

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "task_id": "ppt_39b0e572b738a5ce8c5be600f9cf7b91",
    "task_status": "running",
    "progress": 0.45,
    "result": null,
    "error": null
  }
}
```

##### 成功响应示例

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "task_id": "ppt_39b0e572b738a5ce8c5be600f9cf7b91",
    "task_status": "succeeded",
    "progress": 1,
    "result": {
      "url": "https://zhihu-openapi.bj.bcebos.com/...?authorization=...",
      "expires_at_ms": 1782800000000
    },
    "error": null
  }
}
```

##### 失败响应示例

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "task_id": "ppt_39b0e572b738a5ce8c5be600f9cf7b91",
    "task_status": "failed",
    "progress": 0,
    "result": null,
    "error": {
      "code": "generation_failed",
      "message": "PPT generation failed"
    }
  }
}
```

##### Curl 示例

```bash
curl 'https://developer.zhihu.com/api/v1/ppt-generation/tasks/ppt_39b0e572b738a5ce8c5be600f9cf7b91' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

#### 错误响应

```json
{
  "Code": 10001,
  "Message": "resource_url is not supported",
  "Data": null
}
```

常见错误：

| Code | 说明 |
| :- | :- |
| `10001` | 请求参数错误 |
| `20001` | 鉴权失败或无权限访问 |
| `30001` | 请求过于频繁 |
| `30002` | 额度不足 |
| `40001` | 幂等键与请求参数冲突 |
| `40003` | 活跃任务数超限，请等待已有任务完成后再提交 |
| `90001` | 服务内部错误 |

#### 注意事项

1. 当前仅支持知乎回答和知乎专栏文章链接。
2. `num_pages` 必须在 6 到 21 之间。
3. 查询接口返回的下载链接有效期较短；如果链接过期，重新查询任务可获得新的下载链接。
4. 不要把同一个 `Idempotency-Key` 用于不同请求参数。

---

## 10. 知乎用户数据

读取用户的内容、关注、收藏与收藏夹。默认查 Access Secret 所属账号本人；要查已授权用户，需带 OAuth 换来的 `X-OAuth-Token`。五个接口共用“用户数据”额度，费用归属发起调用的开发者账号。

### 10.1 用户的内容 API

> **速查**
> - 端点：`GET https://developer.zhihu.com/api/v1/user/contents`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`；可选 `X-OAuth-Token: <oauth_access_token>` 代查已授权用户
> - 额度组：`user_data`
> - 备注：`ContentType` 必填（`all` / `answer` / `article` / `zvideo` / `pin` / `question`）。

#### 接口说明

获取知乎用户公开范围内的创作内容，包括回答、文章、视频、想法、问题等。调用接口时需使用知乎开放平台 Access Secret。

开放范围：

- 不提供 OAuth 访问凭证时，获取当前调用方本人数据。
- 查看其他用户数据时，需先取得该用户的知乎 OAuth 授权，并在请求中提供其 OAuth 访问凭证。

#### 接口信息

| 说明 | 值 |
| :- | :- |
| HTTP URL | https://developer.zhihu.com/api/v1/user/contents |
| HTTP Method | GET |

#### 请求参数

##### Header

- Authorization：`Bearer <your_access_secret>`
- X-Request-Timestamp：秒级 Unix 时间戳
- X-OAuth-Token：可选；不传时查询本人，传入时查询该 OAuth 凭证对应的已授权用户
- Content-Type：固定值 `application/json`

##### Query

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| Offset | Int64 | 否 | 分页偏移量，默认 `0` |
| Limit | Int64 | 否 | 返回数量，默认 `20`，最大 `50` |
| ContentType | String | 是 | 内容类型，可选值：`all`、`answer`、`article`、`zvideo`、`pin`、`question`；`all` 表示全部内容类型 |
| SortField | String | 否 | 排序字段，可选值：`like_count`、`ts`，默认 `ts` |
| SortOrder | String | 否 | 排序方向，可选值：`asc`、`desc`，默认 `desc` |

说明：

- `Authorization` 是开放平台接口鉴权凭证。
- 不传 `X-OAuth-Token` 时查询当前调用方本人数据；传入时查询该 OAuth 凭证对应的已授权用户数据。
- 如果返回结果中 `Paging.IsEnd=false`，可将 `Paging.NextOffset` 作为下一次请求的 `Offset`。

#### 响应参数

Data：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| Items | Array[ContentItem] | 是 | 内容列表 |
| Paging | Paging | 是 | 分页信息 |

ContentItem：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| ContentType | String | 是 | 内容类型，固定为小写：`answer`、`article`、`zvideo`、`pin`、`question` |
| Url | String | 是 | 内容链接 |
| CreatedAt | Int64 | 是 | 内容创建时间，秒级时间戳 |
| LikeCount | Int64 | 是 | 点赞数 |
| CommentCount | Int64 | 是 | 评论数 |
| FavoriteCount | Int64 | 是 | 收藏数 |
| Title | String | 是 | 内容标题 |
| Summary | String | 是 | 内容摘要 |

Paging：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| IsEnd | Bool | 是 | 是否已到最后一页 |
| NextOffset | String | 否 | 下一页分页偏移量 |
| Totals | Int64 | 是 | 总数 |

#### 响应示例

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "Items": [
      {
        "ContentType": "answer",
        "Url": "https://www.zhihu.com/answer/123456789",
        "CreatedAt": 1745486539,
        "LikeCount": 128,
        "CommentCount": 12,
        "FavoriteCount": 20,
        "Title": "如何理解某个问题？",
        "Summary": "这是一段内容摘要..."
      }
    ],
    "Paging": {
      "IsEnd": false,
      "NextOffset": "20",
      "Totals": 100
    }
  }
}
```

#### 错误码说明

| 错误码 | 说明 |
| - | - |
| 0 | 成功 |
| 10001 | 参数错误 |
| 20001 | 鉴权失败 |
| 30001 | 频率限制 |
| 30002 | 配额限制 |
| 90001 | 内部错误 |

#### 代码示例

查询本人内容：

```shell
curl -G 'https://developer.zhihu.com/api/v1/user/contents' \
  -d 'ContentType=all' \
  -d 'Limit=20' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

查询已授权用户内容：

```shell
curl -G 'https://developer.zhihu.com/api/v1/user/contents' \
  -d 'ContentType=all' \
  -d 'Limit=20' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H 'X-OAuth-Token: <oauth_access_token>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

### 10.2 用户的关注 API

> **速查**
> - 端点：`GET https://developer.zhihu.com/api/v1/user/followees`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`；可选 `X-OAuth-Token: <oauth_access_token>` 代查已授权用户
> - 额度组：`user_data`
> - 备注：关注列表；分页与排序参数见原文。

#### 接口说明

获取知乎用户公开范围内的关注列表。调用接口时需使用知乎开放平台 Access Secret。

开放范围：

- 不提供 OAuth 访问凭证时，获取当前调用方本人数据。
- 查看其他用户数据时，需先取得该用户的知乎 OAuth 授权，并在请求中提供其 OAuth 访问凭证。

#### 接口信息

| 说明 | 值 |
| :- | :- |
| HTTP URL | https://developer.zhihu.com/api/v1/user/followees |
| HTTP Method | GET |

#### 请求参数

##### Header

- Authorization：`Bearer <your_access_secret>`
- X-Request-Timestamp：秒级 Unix 时间戳
- X-OAuth-Token：可选；不传时查询本人，传入时查询该 OAuth 凭证对应的已授权用户
- Content-Type：固定值 `application/json`

##### Query

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| Offset | Int64 | 否 | 分页偏移量，默认 `0` |
| Limit | Int64 | 否 | 返回数量，默认 `20`，最大 `50` |

#### 响应参数

Data：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| Items | Array[FolloweeItem] | 是 | 关注用户列表 |
| Paging | Paging | 是 | 分页信息 |

FolloweeItem：

| 参数名 | 类型 | 是否必返 | 描述                      |
| :- | :- | :- |:------------------------|
| Fullname | String | 是 | 用户名                     |
| UrlToken | String | 是 | 用户主页标识                  |
| Url | String | 是 | 用户主页 URL                |
| AvatarUrl | String | 是 | 用户头像 URL                |
| Headline | String | 是 | 用户一句话介绍                 |
| Gender | Int16 | 是 | 性别：`0` 未知或保密，`1` 女性，`2` 男性 |
| FollowerCount | Int64 | 是 | 粉丝数                     |

Paging：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| IsEnd | Bool | 是 | 是否已到最后一页 |
| NextOffset | String | 否 | 下一页分页偏移量 |
| Totals | Int64 | 是 | 总数 |

#### 响应示例

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "Items": [
      {
        "Fullname": "知乎用户",
        "UrlToken": "example",
        "Url": "https://www.zhihu.com/people/example",
        "AvatarUrl": "https://picx.zhimg.com/example.jpg",
        "Headline": "一句话介绍",
        "Gender": 0,
        "FollowerCount": 1000
      }
    ],
    "Paging": {
      "IsEnd": false,
      "NextOffset": "20",
      "Totals": 100
    }
  }
}
```

#### 错误码说明

| 错误码 | 说明 |
| - | - |
| 0 | 成功 |
| 10001 | 参数错误 |
| 20001 | 鉴权失败 |
| 30001 | 频率限制 |
| 30002 | 配额限制 |
| 90001 | 内部错误 |

#### 代码示例

查询本人关注列表：

```shell
curl -G 'https://developer.zhihu.com/api/v1/user/followees' \
  -d 'Limit=20' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

查询已授权用户关注列表：

```shell
curl -G 'https://developer.zhihu.com/api/v1/user/followees' \
  -d 'Limit=20' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H 'X-OAuth-Token: <oauth_access_token>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

### 10.3 用户的收藏 API

> **速查**
> - 端点：`GET https://developer.zhihu.com/api/v1/user/collections`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`；可选 `X-OAuth-Token: <oauth_access_token>` 代查已授权用户
> - 额度组：`user_data`
> - 备注：收藏内容；分页与排序参数见原文。

#### 接口说明

获取知乎用户公开范围内的近期收藏内容。调用接口时需使用知乎开放平台 Access Secret。

开放范围：

- 不提供 OAuth 访问凭证时，获取当前调用方本人数据。
- 查看其他用户数据时，需先取得该用户的知乎 OAuth 授权，并在请求中提供其 OAuth 访问凭证。

#### 接口信息

| 说明 | 值 |
| :- | :- |
| HTTP URL | https://developer.zhihu.com/api/v1/user/collections |
| HTTP Method | GET |

#### 请求参数

##### Header

- Authorization：`Bearer <your_access_secret>`
- X-Request-Timestamp：秒级 Unix 时间戳
- X-OAuth-Token：可选；不传时查询本人，传入时查询该 OAuth 凭证对应的已授权用户
- Content-Type：固定值 `application/json`

##### Query

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| Limit | Int64 | 否 | 返回数量，默认 `20` |

#### 响应参数

Data：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| Items | Array[CollectionContentItem] | 是 | 收藏内容列表 |

CollectionContentItem：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| ContentType | String | 是 | 内容类型，固定为小写：`answer`、`article`、`zvideo`、`pin`、`question` |
| Url | String | 是 | 内容链接 |
| CreatedAt | Int64 | 是 | 内容创建时间，秒级时间戳 |
| FavTime | Int64 | 是 | 收藏时间，秒级时间戳 |
| LikeCount | Int64 | 是 | 点赞数 |
| CommentCount | Int64 | 是 | 评论数 |
| FavoriteCount | Int64 | 是 | 收藏数 |
| Title | String | 是 | 内容标题 |
| Summary | String | 是 | 内容摘要 |
| Favlists | Array[FavlistItem] | 是 | 内容所在收藏夹列表 |
| Author | Author | 否 | 内容作者；下游未返回作者时不输出 |

FavlistItem：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| UrlToken | Int64 | 是 | 收藏夹 URL 标识；下游未返回时为 `0` |
| Title | String | 是 | 收藏夹名称 |
| Url | String | 是 | 收藏夹链接 |

Author：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| Name | String | 是 | 作者名称 |
| UrlToken | String | 是 | 作者 URL 标识 |
| Url | String | 是 | 作者主页链接 |
| Gender | Int16 | 是 | 作者性别：`0` 未知，`1` 女性，`2` 男性 |
| Headline | String | 是 | 作者签名 |

#### 响应示例

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "Items": [
      {
        "ContentType": "answer",
        "Url": "https://www.zhihu.com/answer/123456789",
        "CreatedAt": 1745486539,
        "FavTime": 1746000000,
        "LikeCount": 128,
        "CommentCount": 12,
        "FavoriteCount": 20,
        "Title": "如何理解某个问题？",
        "Summary": "这是一段内容摘要...",
        "Author": {
          "Name": "示例作者",
          "UrlToken": "example-author",
          "Url": "https://www.zhihu.com/people/example-author",
          "Gender": 1,
          "Headline": "示例签名"
        },
        "Favlists": [
          {
            "UrlToken": 123456789,
            "Title": "默认收藏夹",
            "Url": "https://www.zhihu.com/collection/123456789"
          }
        ]
      }
    ]
  }
}
```

#### 错误码说明

| 错误码 | 说明 |
| - | - |
| 0 | 成功 |
| 10001 | 参数错误 |
| 20001 | 鉴权失败 |
| 30001 | 频率限制 |
| 30002 | 配额限制 |
| 90001 | 内部错误 |

#### 代码示例

查询本人收藏内容：

```shell
curl -G 'https://developer.zhihu.com/api/v1/user/collections' \
  -d 'Limit=20' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

查询已授权用户收藏内容：

```shell
curl -G 'https://developer.zhihu.com/api/v1/user/collections' \
  -d 'Limit=20' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H 'X-OAuth-Token: <oauth_access_token>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

### 10.4 用户收藏夹列表 API

> **速查**
> - 端点：`GET https://developer.zhihu.com/api/v1/user/favlists`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`；可选 `X-OAuth-Token: <oauth_access_token>` 代查已授权用户
> - 额度组：`user_data`
> - 备注：收藏夹列表；返回的 `UrlToken` 用于 10.5。

#### 接口说明

获取知乎用户公开范围内的收藏夹列表。

开放范围：

- 可获取当前调用方本人数据。
- 如需获取其他用户数据，需先完成知乎 OAuth 授权，并在请求中传入被授权用户的 OAuth 访问凭证。

#### 接口信息

| 说明 | 值 |
| :- | :- |
| HTTP URL | https://developer.zhihu.com/api/v1/user/favlists |
| HTTP Method | GET |

#### 请求参数

##### Header

- Authorization：`Bearer <your_access_secret>`
- X-Request-Timestamp：秒级 Unix 时间戳
- X-OAuth-Token：可选；不传时查询本人，传入时查询该 OAuth 凭证对应的已授权用户

##### Query

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| Limit | Int64 | 否 | 返回数量，默认 `20` |

#### 响应参数

Data：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| Items | Array[FavlistItem] | 是 | 收藏夹列表 |

FavlistItem：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| UrlToken | Int64 | 是 | 收藏夹 URL 标识，可用于查询收藏夹内容 |
| Url | String | 是 | 收藏夹链接 |
| Title | String | 是 | 收藏夹名称 |
| Description | String | 是 | 收藏夹描述 |
| IsPublic | Bool | 是 | 是否公开 |

#### 响应示例

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "Items": [
      {
        "UrlToken": 123456789,
        "Url": "https://www.zhihu.com/collection/123456789",
        "Title": "默认收藏夹",
        "Description": "收藏的公开内容",
        "IsPublic": true
      }
    ]
  }
}
```

#### 错误码说明

| 错误码 | 说明 |
| - | - |
| 0 | 成功 |
| 10001 | 参数错误 |
| 20001 | 鉴权失败 |
| 30001 | 频率限制 |
| 30002 | 配额限制 |
| 90001 | 内部错误 |

#### 代码示例

查询本人收藏夹列表：

```shell
curl -G 'https://developer.zhihu.com/api/v1/user/favlists' \
  -d 'Limit=20' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

查询已授权用户收藏夹列表：

```shell
curl -G 'https://developer.zhihu.com/api/v1/user/favlists' \
  -d 'Limit=20' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H 'X-OAuth-Token: <oauth_access_token>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

### 10.5 收藏夹内容 API

> **速查**
> - 端点：`GET https://developer.zhihu.com/api/v1/user/favlist_contents`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`；可选 `X-OAuth-Token: <oauth_access_token>` 代查已授权用户
> - 额度组：`user_data`
> - 备注：`FavlistUrlToken` 必填，取自收藏夹列表。

#### 接口说明

获取指定收藏夹中的公开内容。

开放范围：

- 可获取当前调用方本人的收藏夹内容。
- 如需获取其他用户数据，需先完成知乎 OAuth 授权，并在请求中传入被授权用户的 OAuth 访问凭证。

#### 接口信息

| 说明 | 值 |
| :- | :- |
| HTTP URL | https://developer.zhihu.com/api/v1/user/favlist_contents |
| HTTP Method | GET |

#### 请求参数

##### Header

- Authorization：`Bearer <your_access_secret>`
- X-Request-Timestamp：秒级 Unix 时间戳
- X-OAuth-Token：可选；不传时查询本人，传入时查询该 OAuth 凭证对应的已授权用户

##### Query

| 名称 | 类型 | 必填 | 说明 |
| :- | :- | :- | :- |
| FavlistUrlToken | Int64 | 是 | 收藏夹 URL 标识，可从用户收藏夹列表 API 返回的 `UrlToken` 获取 |
| Offset | Int64 | 否 | 分页偏移量，默认 `0` |
| Limit | Int64 | 否 | 返回数量，默认 `20` |

#### 响应参数

Data：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| Items | Array[CollectionContentItem] | 是 | 收藏夹内容列表 |
| Paging | Paging | 是 | 分页信息 |

CollectionContentItem：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| ContentType | String | 是 | 内容类型，固定为小写：`answer`、`article`、`zvideo`、`pin`、`question` |
| Url | String | 是 | 内容链接 |
| CreatedAt | Int64 | 是 | 内容创建时间，秒级时间戳 |
| FavTime | Int64 | 是 | 收藏时间，秒级时间戳 |
| LikeCount | Int64 | 是 | 点赞数 |
| CommentCount | Int64 | 是 | 评论数 |
| FavoriteCount | Int64 | 是 | 收藏数 |
| Title | String | 是 | 内容标题 |
| Summary | String | 是 | 内容摘要 |
| Favlists | Array[FavlistItem] | 是 | 内容所在收藏夹列表 |
| Author | Author | 否 | 内容作者；下游未返回作者时不输出 |

FavlistItem：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| UrlToken | Int64 | 是 | 收藏夹 URL 标识；下游未返回时为 `0` |
| Title | String | 是 | 收藏夹名称 |
| Url | String | 是 | 收藏夹链接 |

Author：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| Name | String | 是 | 作者名称 |
| UrlToken | String | 是 | 作者 URL 标识 |
| Url | String | 是 | 作者主页链接 |
| Gender | Int16 | 是 | 作者性别：`0` 未知，`1` 女性，`2` 男性 |
| Headline | String | 是 | 作者签名 |

Paging：

| 参数名 | 类型 | 是否必返 | 描述 |
| :- | :- | :- | :- |
| IsEnd | Bool | 是 | 是否已到最后一页 |
| NextOffset | String | 否 | 下一页分页偏移量 |
| Totals | Int64 | 是 | 总数 |

#### 响应示例

```json
{
  "Code": 0,
  "Message": "success",
  "Data": {
    "Items": [
      {
        "ContentType": "answer",
        "Url": "https://www.zhihu.com/answer/123456789",
        "CreatedAt": 1745486539,
        "FavTime": 1746000000,
        "LikeCount": 128,
        "CommentCount": 12,
        "FavoriteCount": 20,
        "Title": "如何理解某个问题？",
        "Summary": "这是一段内容摘要...",
        "Author": {
          "Name": "示例作者",
          "UrlToken": "example-author",
          "Url": "https://www.zhihu.com/people/example-author",
          "Gender": 1,
          "Headline": "示例签名"
        },
        "Favlists": [
          {
            "UrlToken": 123456789,
            "Title": "默认收藏夹",
            "Url": "https://www.zhihu.com/collection/123456789"
          }
        ]
      }
    ],
    "Paging": {
      "IsEnd": false,
      "NextOffset": "20",
      "Totals": 100
    }
  }
}
```

#### 错误码说明

| 错误码 | 说明 |
| - | - |
| 0 | 成功 |
| 10001 | 参数错误 |
| 20001 | 鉴权失败 |
| 30001 | 频率限制 |
| 30002 | 配额限制 |
| 90001 | 内部错误 |

#### 代码示例

查询本人收藏夹内容：

```shell
curl -G 'https://developer.zhihu.com/api/v1/user/favlist_contents' \
  -d 'FavlistUrlToken=123456789' \
  -d 'Offset=0' \
  -d 'Limit=20' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

查询已授权用户收藏夹内容：

```shell
curl -G 'https://developer.zhihu.com/api/v1/user/favlist_contents' \
  -d 'FavlistUrlToken=123456789' \
  -d 'Offset=0' \
  -d 'Limit=20' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H 'X-OAuth-Token: <oauth_access_token>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

---

## 11. 平台能力

额度查询是调用前的“仪表盘”：不消耗业务额度，可查单个或多个额度组的剩余次数。

### 11.1 额度查询 API

> **速查**
> - 端点：`GET https://developer.zhihu.com/api/v1/quota`
> - 鉴权：`Authorization: Bearer <your_access_secret>` + `X-Request-Timestamp: <秒级 Unix 时间戳>`
> - 额度组：不适用（查询本身不消耗业务额度）
> - 备注：`APIIDs` 逗号分隔，且只能出现一次；不传则返回全部已配置额度项。

#### 接口说明

您可以通过 API 查询当前 Access Secret 所属账号在自然日内的各项能力的每日限免额度，该查询不会消耗业务额度。

具体您也可以点击「个人中心」 - 「用量统计」，查看对应的额度。

#### 请求

```http
GET /api/v1/quota
```

##### 请求头

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `Authorization` | 是 | `Bearer <your_access_secret>` |
| `X-Request-Timestamp` | 是 | Unix 秒级时间戳，与服务端时间相差不能超过 10 分钟 |

##### Query 参数

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `APIIDs` | String | 否 | 多个 API ID 用逗号分隔，`APIIDs` 参数只能出现一次；未提供时返回当前已配置的可展示额度 |

##### 可查询额度项

| API ID | 名称 | 覆盖范围 |
| --- | --- | --- |
| `global_search` | 全网搜索 | 全网搜索 |
| `zhihu_search` | 知乎搜索 | 知乎内容搜索 |
| `hot_list` | 热榜 | 知乎热榜 |
| `question_discovery` | 问题发现 | 问题推荐及问题回答摘要 |
| `zhida_openai` | 直答 | 直答服务 |
| `tools` | 小工具 | PDF 解析及 PPT 生成 |
| `knowledge` | 知识库 | 知识库文件上传、知识库列表、知识库内容列表及知识库检索 |
| `user_data` | 知乎用户数据 | 用户创作列表、关注、收藏及收藏夹数据 |
| `creator` | 创作能力 | 本人全文、评论、账号统计、单篇统计 |

不传`APIIDs`时按上述顺序返回当前已配置额度项；尚未接入额度配置的API会被省略，不会导致整个列表失败。显式请求多个API时同样返回其中已配置的子集；若全部尚未配置，成功返回空数组。

实际额度以查询结果为准；账号关联多个租户时，查询结果会汇总相关租户额度。

指定额度项示例：

```http
GET /api/v1/quota?APIIDs=knowledge,zhihu_search
```

#### 响应

```json
{
  "Code": 0,
  "Message": "success",
  "Data": [
    {
      "APIID": "knowledge",
      "APIName": "知识库",
      "TotalQuota": 500,
      "TotalUsed": 12,
      "RemainingQuota": 488
    }
  ]
}
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `APIID` | String | 额度项 ID |
| `APIName` | String | 额度项名称 |
| `TotalQuota` | Int64 | 当前自然日总额度 |
| `TotalUsed` | Int64 | 当前自然日已使用额度 |
| `RemainingQuota` | Int64 | 当前自然日剩余额度，最低为 0 |

#### 调用示例

```bash
curl -G 'https://developer.zhihu.com/api/v1/quota' \
  --data-urlencode 'APIIDs=knowledge,zhihu_search' \
  -H 'Authorization: Bearer <your_access_secret>' \
  -H "X-Request-Timestamp: $(date +%s)"
```

#### 错误码

| Code | 说明 |
| --- | --- |
| `10001` | `APIIDs`参数格式错误或包含未知API ID；旧客户端参数不兼容时提示更新到最新版Zhihu CLI |
| `20001` | Access Secret 鉴权失败 |
| `30001` | 请求频率超过限制，请稍后重试 |
| `90001` | 额度数据读取失败 |

---

## 12. 其他接入方式

除 REST API 外，官方还提供 MCP、CLI/Skill 和 OAuth。它们最终调用的能力与前面章节一致，差别在接入形态与鉴权边界。

### 12.1 知乎 MCP

> **速查**
> - 端点：`https://developer.zhihu.com/api/mcp/v1`
> - 鉴权：`Authorization: Bearer <your_access_secret>`（客户端配置）
> - 额度组：按实际调用的工具计（搜索 / 热榜 / 直答）
> - 备注：适合 Codex、WorkBuddy、Claude Code、Cursor 等支持 MCP 的客户端；工具：`zhihu_search`、`global_search`、`hot_list`、`zhida`。

在 Codex、WorkBuddy、Claude Code、Cursor 等 AI 客户端中接入知乎 MCP，即可搜索知乎和全网内容、查看知乎热榜、使用知乎直答。

#### 准备工作

登录[知乎数据开放平台个人中心](https://developer.zhihu.com/profile)，生成 Access Secret。将下方配置中的 `your_access_secret` 替换为自己的 Access Secret，保留前面的 `Bearer `（含空格）。

服务地址：`https://developer.zhihu.com/api/mcp/v1`

Access Secret 只填写在自己的客户端配置中，请勿分享包含密钥的配置或截图。各项能力的权限与额度见[额度说明](https://developer.zhihu.com/console/docs?key=quota)。

#### Codex

##### 1. 添加配置

打开用户目录下的 `~/.codex/config.toml`，在文件末尾添加以下内容。Windows 对应路径为 `%USERPROFILE%\.codex\config.toml`。

```toml
[mcp_servers.zhihu]
url = "https://developer.zhihu.com/api/mcp/v1"
http_headers = { Authorization = "Bearer your_access_secret" }
```

如果已有 `[mcp_servers.zhihu]` 配置，直接修改该段，不要重复添加。保留文件中的其他配置。

Codex 本地客户端共用这份 MCP 配置，配置项说明见 [Codex 官方文档](https://developers.openai.com/codex/mcp/)。

##### 2. 启用并使用

保存配置后重启 Codex，打开新对话。使用 Codex CLI 时，可以输入 `/mcp` 查看 `zhihu` 的连接状态和工具列表。

发送以下内容，确认能获取热榜：

```text
请使用 zhihu MCP 查看知乎热榜，列出前 5 个话题及链接。
```

#### WorkBuddy

##### 1. 添加自定义连接器

打开 WorkBuddy 的「连接器」页面，点击右上角的「自定义连接器」，进入「配置 MCP」。如果侧栏显示「专家·技能·连接器」，先进入该页面，再切换到「连接器」。

填入以下配置，并替换 Access Secret。如果已有其他服务，只需将 `zhihu` 这一项添加到现有的 `mcpServers` 中。

```json
{
  "mcpServers": {
    "zhihu": {
      "type": "streamableHttp",
      "url": "https://developer.zhihu.com/api/mcp/v1",
      "headers": {
        "Authorization": "Bearer your_access_secret"
      }
    }
  }
}
```

保存后返回连接器列表，启用 `zhihu`。入口说明见 [WorkBuddy 连接器文档](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Connector)，配置格式见 [WorkBuddy MCP 配置说明](https://open.workbuddy.cn/docs/connector)。

##### 2. 在对话中使用

新建对话，在连接器选择中启用 `zhihu`，然后发送：

```text
请使用 zhihu MCP 搜索知乎上关于“如何开始跑步”的经验，整理主要建议并附上原文链接。
```

#### Claude Code

##### 1. 添加服务

在终端执行以下命令，将 `your_access_secret` 替换为自己的 Access Secret：

```sh
claude mcp add --transport http --scope user --header "Authorization: Bearer your_access_secret" zhihu https://developer.zhihu.com/api/mcp/v1
```

`--scope user` 表示在当前用户的所有项目中使用。配置方式见 [Claude Code 官方文档](https://code.claude.com/docs/en/mcp)。

##### 2. 在对话中使用

重新打开 Claude Code，输入 `/mcp` 检查 `zhihu` 的连接状态，然后发送：

```text
请使用 zhihu MCP 搜索知乎上关于“如何学习 Go 语言”的经验，整理学习建议并附上原文链接。
```

#### Cursor

##### 1. 添加配置

打开用户目录下的 `~/.cursor/mcp.json`，文件不存在时新建。Windows 对应路径为 `%USERPROFILE%\.cursor\mcp.json`。

填入以下配置，并替换 Access Secret。如果已有其他服务，只需将 `zhihu` 这一项添加到现有的 `mcpServers` 中。

```json
{
  "mcpServers": {
    "zhihu": {
      "url": "https://developer.zhihu.com/api/mcp/v1",
      "headers": {
        "Authorization": "Bearer your_access_secret"
      }
    }
  }
}
```

这份用户配置可在不同项目中使用，配置项说明见 [Cursor 官方文档](https://cursor.com/help/customization/mcp)。

##### 2. 在 Agent 中使用

保存配置后重启 Cursor，打开 Agent 对话，确认工具列表中已启用 `zhihu` 的工具，然后发送：

```text
请使用 zhihu MCP 搜索全网关于“Go 语言性能优化”的资料，整理要点并附上来源链接。
```

#### 使用示例

连接成功后，可以直接用自然语言提出需求：

| 能力 | 工具 | 示例 |
| --- | --- | --- |
| 知乎搜索 | `zhihu_search` | 搜索知乎上关于远程办公的经验，列出不同观点和原文链接。 |
| 全网搜索 | `global_search` | 搜索最近关于固态电池的新闻，注明来源。 |
| 知乎热榜 | `hot_list` | 看看今天知乎热榜前 10 个话题。 |
| 知乎直答 | `zhida` | 使用知乎直答的 zhida-fast-1p5 模型，解释什么是 RAG。 |

知乎直答支持 `zhida-fast-1p5`（快速回答）、`zhida-thinking-1p5`（深度思考）和 `zhida-agent`（智能检索与回答）。

客户端会根据你的需求选择工具。需要指定来源时，可以在提问中加上“请使用 zhihu MCP”。

#### 常见问题

**连接失败怎么办？**

检查服务地址是否完整、Access Secret 是否已替换，以及 `Bearer` 后是否保留了一个空格。修改后重新连接；如果客户端要求选择连接方式，选择 Streamable HTTP。

**已连接，但调用工具失败怎么办？**

连接成功不代表所有工具都有可用权限和额度。先检查 Access Secret 和[剩余额度](https://developer.zhihu.com/console/docs?key=quota)；仍然失败时，提供调用时间、工具名称和错误提示以便排查，不要提供密钥。

**看不到知乎工具怎么办？**

确认 `zhihu` 已启用，并在当前对话中可用。重新打开对话或重启客户端后再试。

#### 从独立 MCP 地址迁移

按上面的步骤添加 `zhihu`，确认可以使用后，停用客户端中原有的知乎搜索、全网搜索、热榜或直答 MCP 配置，避免工具重复出现。原有服务地址继续可用。

### 12.2 Zhihu CLI 与配套 Skill

> **速查**
> - 安装包：`https://developer-cdn.zhihu.com/zhihu-cli/releases/stable/skill/zhihu-cli-skill.zip`
> - 鉴权：本机配置 Access Secret；CLI 只查该凭证所属账号
> - 额度组：按实际调用的能力计
> - 备注：把配套 Skill 交给 Agent 后，由 Agent 选择能力；CLI 不支持 `X-OAuth-Token` 代查他人。

#### 12.2.1 配套 Skill 一览

四个 Skill 分别对应搜索、全网搜索、直答、热榜；完整说明与参数在各自 zip 内。

| Skill | 下载地址 | 对应能力 |
| --- | --- | --- |
| 知乎搜索 Skill | <https://developer.zhihu.com/download/zhihu_search_skills.zip> | 知乎站内搜索 |
| 全网搜索 Skill | <https://developer.zhihu.com/download/global_search_skills.zip> | 全网搜索 |
| 直答 Skill | <https://developer.zhihu.com/download/zhida_skills.zip> | 知乎直答 |
| 知乎热榜 Skill | <https://developer.zhihu.com/download/hot_list_skills.zip> | 知乎热榜 |

#### 12.2.2 官方 CLI 文档

![Zhihu CLI](https://developer-cdn.zhihu.com/zhihu-cli/docs/zhihu-cli-overview.png)

Zhihu CLI 是知乎数据开放平台面向 AI Agent 提供的官方命令行工具。

把配套 Skill 交给 Agent，它就能搜索知乎和全网内容、查看知乎热榜、调用知乎直答、发现适合回答的问题、查看问题下的回答摘要，还能在获得 Access Secret 后读取你自己的创作、关注与收藏，查询开放 API 剩余额度，以及按需读取、检索和上传知识库。

你不需要记接口或处理鉴权。告诉 Agent 想完成什么，它会选择合适的能力，并保留原始内容链接。

复制下面文字发送给你的 AI：

```text
请下载安装 zhihu-cli skill 并完成初始化配置
https://developer-cdn.zhihu.com/zhihu-cli/releases/stable/skill/zhihu-cli-skill.zip
```

##### 能力一览

| 能力 | 适合解决什么问题 |
|---|---|
| 搜索知乎 | 查找社区里的真实经验、不同观点和具体案例 |
| 搜索全网 | 补充新闻、官网及其他外部资料 |
| 知乎热榜 | 了解当下正在发生和被关注的议题 |
| 知乎直答 | 对目标清晰的问题快速获得综合答案 |
| 问题发现 | 根据你的画像或指定主题推荐适合回答的问题 |
| 问题回答摘要 | 查看一个问题下的回答摘要和原文链接 |
| 本人创作全文、评论与数据 | 分别查看本人全文、评论、账号统计或单篇统计 |
| 我的创作 | 回顾自己的回答、文章、视频、想法和问题 |
| 我的关注 | 理解长期关注的人与知识方向 |
| 我的收藏 | 从收藏夹和近期收藏中找回积累的资料 |
| 知识库 | 查看知识库、检索资料，或上传明确指定的单个文件 |
| 额度查询 | 查看当前已配置的全网搜索、知乎搜索、热榜、问题发现、知乎用户数据、创作能力、直答、知识库和小工具当日统一额度 |


你可以直接这样说：

- “先看知乎用户怎么评价，再找几篇官方资料交叉核对。”
- “看看今天知乎上大家在讨论什么，补充事件背景。”
- “根据我的画像推荐几个适合回答的问题。”
- “推荐几个关于 AI Agent 的问题，再看看其中一个问题下有哪些回答。”
- “从我的创作里找出关于 AI 搜索的内容，整理一条时间线。”
- “读取我这篇文章的全文。”
- “看看我这篇回答下有哪些评论。”
- “查看我的账号创作数据，再看看这篇文章的数据表现。”
- “看看我最近收藏了什么，总结近期最关注的三个主题。”
- “在我的知识库里检索退款规则，并列出对应原始资料。”
- “把这份 PDF 上传到默认知识库，显示上传进度。”
- “查看我今天各项开放 API 还剩多少额度。”

Zhihu CLI 负责获取真实数据和链接。整理成报告、表格或 PPT，则取决于你所使用的 Agent 还具备哪些能力。

各项能力的额度与共享关系见[额度说明](https://developer.zhihu.com/console/docs?key=quota)，也可以直接让 Agent 查询剩余额度。


##### 开始使用

###### 1. 把 Skill 发给 Agent

复制下面文字发送给你的 AI Agent：

```text
请下载安装 zhihu-cli skill 并完成初始化配置
https://developer-cdn.zhihu.com/zhihu-cli/releases/stable/skill/zhihu-cli-skill.zip
```


###### 2. 生成 Access Secret

打开知乎数据开放平台个人中心：

<https://developer.zhihu.com/profile>

使用知乎账号登录并生成 Access Secret。请只在与 Agent 的私密对话中发送，不要放进公开群聊、文档或代码仓库。

Agent 会通过标准输入把凭证交给 Zhihu CLI。验证成功后，凭证保存在 macOS Keychain、Windows Credential Manager 或 Linux 桌面的 Secret Service，不会写入 Skill 文件夹和普通配置文件。Linux 的 SSH、CI 或容器场景通常由宿主 Secret Store 通过进程级环境变量注入。

###### 3. 完成验证

Agent 会检查安装状态、版本兼容性和凭证有效性，并发起一次最小内容请求。内容列表为空也不影响验证，只要开放平台正常返回成功状态即可。

完成后，直接用自然语言提出任务，不需要手动输入 CLI 命令。

##### 数据与安全边界

1. **只查询当前凭证所属账号。** Zhihu CLI 不接受 OAuth Token、用户 ID 或其他代查参数。
2. **个人数据按需读取。** Agent 不应默认遍历全部关注和收藏。
3. **摘要不等于完整原文。** 需要准确理解时，应继续访问返回的原始链接。
4. **更新不会静默执行。** Agent 会先征得同意；更新服务也不会接收 Access Secret、查询内容或个人数据。
5. **知识库按需操作。** Agent 不应自动遍历全部知识库，也只会在你明确指定文件并授权后上传；上传进度写入诊断流，最终结果仍保持机器可读 JSON。

##### Access Secret 与 OAuth

Zhihu CLI 使用 Access Secret，服务于“让自己的 Agent 使用自己的知乎数据”。

第三方 Web 应用如果需要集成知乎登录、代表其他授权用户访问数据，应单独接入知乎 OAuth，不应把 Access Secret 分发给应用用户。

##### 常见问题

###### 为什么新会话会先检查状态？

Skill、CLI 和云端版本可能变化。每个 Session 首次激活时检查一次，可以确认能力是否可用和兼容。网络失败只会显示“暂时无法确认”，不会误报为最新版。

###### Agent 会自动升级吗？

不会。存在更新时，Agent 会先完成当前任务，再询问是否更新。

###### 可以查询其他知乎用户的个人数据吗？

不可以。Zhihu CLI 只查询 Access Secret 所属账号。访问其他授权用户的数据属于第三方应用场景，需要接入知乎 OAuth。

##### 现在，试着把问题交给 Agent

```text
帮我看看知乎上最近有哪些值得关注的 AI 话题。
先看热榜，再搜索知乎和全网资料，
最后给我一份带原文链接的简短总结。
```

### 12.3 知乎 OAuth 应用集成

> **速查**
> - 端点 1：`GET https://openapi.zhihu.com/authorize`
> - 端点 2：`POST https://openapi.zhihu.com/access_token`
> - 鉴权：OAuth 2.0 授权码模式：`app_id` + `app_key` + `authorization_code`
> - 额度组：授权本身不计费；用 token 取数按 `user_data` 计费，费用归开发者
> - 备注：`access_token` 有效期 3600 秒；换取后放进 `X-OAuth-Token` 请求头。

本文面向需要集成知乎第三方登录的 Web 应用，介绍如何通过知乎 OAuth 2.0 服务完成账号授权与登录接入。

注：知乎 OAuth 能力是为了集成知乎作为三方登录功能与获取授权用户下的个人信息而使用，如果您只是为了使用知乎数据开放平台上的通用 API 以及查看自己的相关数据，则无需接入，可以直接使用开放平台个人中心创建的 Access Secret 进行调用。

#### 一、前置准备

接入前，需要申请应用凭证 `app_id` 和 `app_key`：

- 申请邮箱：`openplatform@zhihu.com`
- 邮件主题：`<公司/组织/产品名称>申请接入知乎 OAuth 服务`
- **申请邮件材料必填内容包含：**
  - 应用名称
  - 应用简介
  - 应用图标，分辨率 >= 256x256，附件形式发送。
  - 授权回调地址 URL，OAuth 授权完成后的回调地址`redirect_uri`
  - 申请人姓名
  - 申请人手机号
  - 申请人知乎个人中心地址，如：https://www.zhihu.com/people/xxx
  - 申请获取用户权限（多选）：A.邮箱 B.手机 C.公开内容（包含个人创作内容、关注用户列表、公开收藏夹）

注意，您申请获取的用户权限，将会在用户授权时展示给用户进行二次确认，请谨慎选择。


#### 二、授权流程

知乎 OAuth API 采用标准的 OAuth 2.0 Authorization Code Flow。

##### 1. 引导用户授权

用户点击登录按钮后，Web 应用将用户跳转至知乎授权页面：

```text
https://openapi.zhihu.com/authorize?redirect_uri={redirect_uri}&app_id={app_id}&response_type=code
```

##### 2. 用户确认授权

用户在知乎完成登录并确认授权后，平台会将请求重定向至申请时配置的 `redirect_uri`，并携带授权码：

```text
{redirect_uri}?authorization_code={authorization_code}
```

##### 3. 换取 Access Token

应用后端使用第 2 步获取的 `authorization_code`，调用“获取 access_token”接口换取 `access_token`。

##### 4. 获取用户信息

使用 `access_token` 调用“获取用户信息”接口，获取当前授权用户的基本信息。

> `authorization_code` 的交换和 `access_token` 的使用应在应用后端完成，避免泄露 `app_key` 和用户令牌。

#### 三、获取 Access Token

##### 接口说明

使用用户授权后获得的 `authorization_code` 换取 `access_token`。完整授权流程参见[二、授权流程](#二-授权流程)。

##### 接口信息

| 说明 | 值 |
|---|---|
| HTTP URL | `https://openapi.zhihu.com/access_token` |
| HTTP Method | `POST` |

##### 请求参数

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `app_id` | string | 是 | 第三方 APP_ID，需向知乎申请 |
| `app_key` | string | 是 | 第三方 APP_KEY，需向知乎申请 |
| `grant_type` | string | 是 | 固定值：`authorization_code` |
| `redirect_uri` | string | 是 | 申请 APP_ID 时填写的重定向地址 |
| `code` | string | 是 | 用户授权后生成的 `authorization_code` |

##### 响应数据

###### 成功响应示例

```json
{
  "access_token": "xxx",
  "token_type": "Bearer",
  "expires_in": 3600
}
```

###### 响应字段说明

| 字段 | 类型 | 说明 |
|---|---|---|
| `access_token` | string | 访问令牌 |
| `token_type` | string | 令牌类型，如 `Bearer` |
| `expires_in` | long | 过期时间，单位为秒 |

##### cURL 示例

```bash
curl -s -X POST "https://openapi.zhihu.com/access_token" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "app_id=${APP_ID}" \
  -d "app_key=${APP_KEY}" \
  -d "grant_type=authorization_code" \
  -d "redirect_uri=${REDIRECT_URI}" \
  -d "code=${CODE}"
```

---

## 13. 额度与计费

每个额度组有独立的每日免费额度，按北京时间 00:00 重置、不结转；失败请求不计费。下面先给速查，再附官方价格表原文。

### 13.1 速查

- 调用前先查 `GET /api/v1/quota`，确认目标额度组的 `RemainingQuota`；查询本身不消耗业务额度。
- 同一知乎账号下的多个 Access Secret 共用额度；账号关联多个租户时，查询结果汇总相关租户额度。
- 免费额度用完后，费用依次从体验余额、充值余额支付；单次调用不拆分两种余额，余额不足时请求不执行。
- 鉴权失败、参数错误、限流等未成功的请求不计费；流式服务开始输出有效内容后按一次成功调用计量。
- 使用 OAuth 查询其他用户数据时，费用归属发起调用的开发者账号，不由授权用户支付。
- 各接口页只对部分能力写了默认次数，**统一以额度查询的实时结果为准**；完整价格见 13.2。

### 13.2 官方「服务价格」原文

#### 一、调用说明

下列服务按成功调用次数计费。价格为人民币含税价，以「元／千次」展示；不足千次也按实际付费调用次数计算。

鉴权失败、参数错误、触发限流等未成功的请求不计费。流式服务开始输出有效内容后，按一次成功调用计量。免费额度用完后，调用费用依次从体验余额、充值余额中支付；单次调用不拆分使用两种余额，余额不足时请求不执行。

使用 OAuth 授权查询其他用户数据时，费用归属于发起调用的开发者账号，不由授权用户支付。

#### 二、每日免费额度

平台提供每日免费调用额度。**部分服务共用同一额度组**：调用组内任一服务，都会消耗该组的剩余免费次数。同一知乎账号下的多个 Access Secret 共用该账号的额度。每日额度按北京时间 00:00 重置，未用完的次数不结转。**每日免费额度属于限时优惠，后续可能根据活动情况调整。**

各服务适用的额度及当前剩余次数，请前往「个人中心 - 用量统计 - 各接口限免额度」查看。

#### 三、具体服务的价格

下表为每日免费额度用完后，支持继续付费调用的服务单价。

##### 搜索与 AI 服务

| 服务 | 单价 |
|---|---:|
| 全网搜索 | 5 元／千次 |
| 知乎搜索 | 20 元／千次 |
| 知乎热榜 | 10 元／千次 |
| 直答 Agent | 20 元／千次 |

##### 用户数据服务

| 服务 | 单价 |
|---|---:|
| 用户创作内容摘要 | 10 元／千次 |
| 获取关注用户列表 | 10 元／千次 |
| 获取收藏夹以及收藏内容 | 10 元／千次 |

##### 创作者服务

| 服务 | 单价 |
|---|---:|
| 我的创作全文 | 10 元／千次 |
| 我的创作评论 | 10 元／千次 |
| 账号创作数据 | 10 元／千次 |
| 单篇创作数据 | 10 元／千次 |

##### 问题发现服务

| 服务 | 单价 |
|---|---:|
| 问题回答 | 20 元／千次 |

##### 知识库服务

| 服务 | 单价 |
|---|---:|
| 知识库列表 | 1 元／千次 |
| 知识库内容列表 | 1 元／千次 |
| 知识库文件上传 | 10 元／千次 |
| 知识库检索 | 10 元／千次 |

---

## 14. 附录

端点速查、官方文档索引、已知不一致与维护方式。

### 14.1 端点速查

| # | Method | 完整 URL | 文档 key | 章节 |
| --- | --- | --- | --- | --- |
| 1 | `GET` | `https://developer.zhihu.com/api/v1/content/zhihu_search` | `zhihu_search` | 3.1 |
| 2 | `GET` | `https://developer.zhihu.com/api/v1/content/global_search` | `global_search` | 3.2 |
| 3 | `GET` | `https://developer.zhihu.com/api/v1/content/hot_list` | `hot_list` | 4.1 |
| 4 | `POST` | `https://developer.zhihu.com/v1/chat/completions` | `zhida` | 5.1 |
| 5 | `GET` | `https://developer.zhihu.com/api/v1/user/question_recommendations` | `question_recommendations` | 6.1 |
| 6 | `GET` | `https://developer.zhihu.com/api/v1/content/question_answers` | `question_answers` | 6.2 |
| 7 | `GET` | `https://developer.zhihu.com/api/v1/user/content_detail` | `user_content_detail` | 7.1 |
| 8 | `GET` | `https://developer.zhihu.com/api/v1/user/content_comments` | `user_content_comments` | 7.2 |
| 9 | `GET` | `https://developer.zhihu.com/api/v1/user/creator_account_stats` | `creator_account_stats` | 7.3 |
| 10 | `GET` | `https://developer.zhihu.com/api/v1/user/creator_content_stats` | `creator_content_stats` | 7.4 |
| 11 | `GET` | `https://developer.zhihu.com/api/v1/knowledge/bases` | `knowledge_bases` | 8.1 |
| 12 | `GET` | `https://developer.zhihu.com/api/v1/knowledge/bases/{KnowledgeBaseID}/items` | `knowledge_base_items` | 8.2 |
| 13 | `POST` | `https://developer.zhihu.com/api/v1/knowledge/files` | `knowledge_file_upload` | 8.3 |
| 14 | `POST` | `https://developer.zhihu.com/api/v1/knowledge/search` | `knowledge_search` | 8.4 |
| 15 | `POST` | `https://developer.zhihu.com/resources/v1/files` | `pdf_parse` | 9.1 |
| 16 | `POST` | `https://developer.zhihu.com/api/v1/pdf-parse/tasks` | `pdf_parse` | 9.1 |
| 17 | `GET` | `https://developer.zhihu.com/api/v1/pdf-parse/tasks/{task_id}` | `pdf_parse` | 9.1 |
| 18 | `POST` | `https://developer.zhihu.com/api/v1/ppt-generation/tasks` | `ppt_generation` | 9.2 |
| 19 | `GET` | `https://developer.zhihu.com/api/v1/ppt-generation/tasks/{task_id}` | `ppt_generation` | 9.2 |
| 20 | `GET` | `https://developer.zhihu.com/api/v1/user/contents` | `user_contents` | 10.1 |
| 21 | `GET` | `https://developer.zhihu.com/api/v1/user/followees` | `user_followees` | 10.2 |
| 22 | `GET` | `https://developer.zhihu.com/api/v1/user/collections` | `user_collections` | 10.3 |
| 23 | `GET` | `https://developer.zhihu.com/api/v1/user/favlists` | `user_favlists` | 10.4 |
| 24 | `GET` | `https://developer.zhihu.com/api/v1/user/favlist_contents` | `favlist_contents` | 10.5 |
| 25 | `GET` | `https://developer.zhihu.com/api/v1/quota` | `quota` | 11.1 |
| 26 | `GET` | `https://openapi.zhihu.com/authorize` | `zhihu_oauth_integrated` | 12.3 |
| 27 | `POST` | `https://openapi.zhihu.com/access_token` | `zhihu_oauth_integrated` | 12.3 |

### 14.2 官方文档索引

抓取时官方文档站共有 31 篇文档，下表给出全部索引及在本文中的落点，便于核对是否漏收。

| # | 分类 | key | 标题 | 本文落点 |
| --- | --- | --- | --- | --- |
| 1 | 开始使用 | `authorization` | 鉴权 | 摘要见 0.3 |
| 2 | 开始使用 | `zhihu_cli` | Zhihu CLI | 全文见 12.2 |
| 3 | 开始使用 | `unified_mcp` | 知乎 MCP | 全文见 12.1 |
| 4 | 开始使用 | `quota` | 额度查询 API | 全文见 11.1 |
| 5 | 开始使用 | `billing_price` | 服务价格 | 全文见 13.2 |
| 6 | 知乎搜索 | `zhihu_search` | 知乎搜索 API | 全文见 3.1 |
| 7 | 知乎搜索 | `zhihu_search_skill` | 知乎搜索 Skill | 摘要见 12.2.1 |
| 8 | 全网搜索 | `global_search` | 全网搜索 API | 全文见 3.2 |
| 9 | 全网搜索 | `global_search_skill` | 全网搜索 Skill | 摘要见 12.2.1 |
| 10 | 直答 | `zhida` | 直答 API | 全文见 5.1 |
| 11 | 直答 | `zhida_skill` | 直答 Skill | 摘要见 12.2.1 |
| 12 | 热榜 | `hot_list` | 知乎热榜 API | 全文见 4.1 |
| 13 | 热榜 | `hot_list_skill` | 知乎热榜 Skill | 摘要见 12.2.1 |
| 14 | 问题发现 | `question_recommendations` | 问题推荐 API | 全文见 6.1 |
| 15 | 问题发现 | `question_answers` | 问题回答 API | 全文见 6.2 |
| 16 | 创作能力 | `user_content_detail` | 我的创作全文 API | 全文见 7.1 |
| 17 | 创作能力 | `user_content_comments` | 我的创作评论 API | 全文见 7.2 |
| 18 | 创作能力 | `creator_account_stats` | 账号创作数据 API | 全文见 7.3 |
| 19 | 创作能力 | `creator_content_stats` | 单篇创作数据 API | 全文见 7.4 |
| 20 | 知识库 | `knowledge_bases` | 知识库列表 API | 全文见 8.1 |
| 21 | 知识库 | `knowledge_base_items` | 知识库内容列表 API | 全文见 8.2 |
| 22 | 知识库 | `knowledge_file_upload` | 知识库文件上传 API | 全文见 8.3 |
| 23 | 知识库 | `knowledge_search` | 知识库检索 API | 全文见 8.4 |
| 24 | 小工具 | `pdf_parse` | PDF 解析 API | 全文见 9.1 |
| 25 | 小工具 | `ppt_generation` | PPT 生成 API | 全文见 9.2 |
| 26 | 知乎用户数据 | `zhihu_oauth_integrated` | 接入知乎 OAuth | 全文见 12.3 |
| 27 | 知乎用户数据 | `user_contents` | 用户的内容 API | 全文见 10.1 |
| 28 | 知乎用户数据 | `user_followees` | 用户的关注 API | 全文见 10.2 |
| 29 | 知乎用户数据 | `user_collections` | 用户的收藏 API | 全文见 10.3 |
| 30 | 知乎用户数据 | `user_favlists` | 用户收藏夹列表 API | 全文见 10.4 |
| 31 | 知乎用户数据 | `favlist_contents` | 收藏夹内容 API | 全文见 10.5 |

### 14.3 已知不一致与注意事项

1. **OAuth 缺少“获取用户信息”端点。** 官方文档在换取 `access_token` 后只写了“使用 access_token 获取用户信息”，没有给出接口地址、参数与响应；本文照录并在此标注，未臆造端点，需以官方后续更新为准。
2. **全网搜索示例 JSON 无法直接解析。** 官方响应示例的字符串值内含未转义的双引号，且对象末尾有多余逗号，原文如此；本文保留原样，仅作字段参考，不能直接 `JSON.parse`。
3. **直答路径没有 `/api` 前缀。** 正确端点是 `https://developer.zhihu.com/v1/chat/completions`，且只接受 `model`、`messages`、`stream` 三个字段，不要按 OpenAI 全量参数传。
4. **PDF 上传不在 `/api/v1` 下。** 文件上传端点是 `https://developer.zhihu.com/resources/v1/files`，拿到 `file_id` 后再创建解析任务。
5. **默认额度只写了一部分。** 各接口页只对部分能力给出默认次数，且低额度账号不同；统一以 `GET /api/v1/quota` 的实时结果为准。
6. **官方文档是单页 SPA。** 直接 `curl https://developer.zhihu.com/docs?key=xxx` 拿不到正文；正文由 `https://developer.zhihu.com/console/api/v3/docs` 返回（见 14.4）。
7. **相对链接已绝对化。** 原文中的 `/docs?key=quota`、`/console/docs?key=quota` 等相对链接已统一改为 `https://developer.zhihu.com` 开头，其余文字未改。
8. **知识库检索的两个范围参数。** `KnowledgeBaseIDs` 与 `RecallScopes` 至少一个非空；`RecallScopes` 取 `personal` / `subscription` / `public`，与指定知识库同时传入时搜索范围取并集。
9. **两套凭证不要混用。** `Authorization: Bearer` 是调用方凭证，`X-OAuth-Token` 是用户授权令牌；代查已授权用户时两者都要（查本人只需 Bearer），OAuth token 过期需重新授权。
10. **CLI 不支持代查。** CLI 只查 Access Secret 所属账号，不提供 `X-OAuth-Token` 参数；要代查已授权用户请走 REST + OAuth。

### 14.4 维护说明

官方文档仍在更新。需要刷新本文时，重新抓取文档 JSON 并重跑生成脚本：

```bash
# 1. 抓取官方文档 JSON（页面是 SPA，正文在这个接口里）
curl -sS 'https://developer.zhihu.com/console/api/v3/docs' -o tmp/zhihu-docs.json

# 2. 重新生成 docs/zhihu-openapi.md（脚本在 tmp/，不入库）
node tmp/gen-zhihu-openapi.mjs
```

抓取与整理日期：2026-12-02。若接口字段、额度或价格发生变化，以官网 <https://developer.zhihu.com/docs> 为准。
