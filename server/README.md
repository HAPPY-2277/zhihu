# 代理服务（server/）

最小 `/hook` 与 `/neighbors` 两个端点，外加 2026-12-07 新增的作品落地页与知乎 OAuth 联调端点：

- `/`：作品落地页（黑客松「可运行体验链接」），含安装步骤、下载入口与 OAuth 卡片。
- `/hook`：接收扩展出站的四字段载荷（`contentId / title / sessionId / paragraphs`），调用 OpenAI 兼容的 LLM，返回结构化草稿。
- `/neighbors`：用帖子标题调知乎搜索开放接口，返回「知识图谱邻居」（只透出公开展示字段）。
- `/api/oauth/status|start|run-all|logout`、`/auth/callback`：知乎 OAuth 联调（见下节），token 只放 AES-GCM 加密的 HttpOnly cookie。

**密钥只在服务端环境变量里**，仓库与扩展产物中零命中。

## 上线状态（2026-12-07）

| 部署 | 地址 | 状态 |
|---|---|---|
| Netlify Functions（交付默认） | `https://zhpet-hook-proxy.netlify.app` | `/` 落地页 200、`/neighbors` 200、`/hook` 200（`zhida-fast-1p5`）、`/download/zhihu-kanshan-v0.1.0.zip` 200（9.99 MB）、`/api/oauth/status` `configured:true`；扩展默认指向 |
| Cloudflare Workers（海外备用） | `https://zhpet-hook-proxy.zhpet.workers.dev` | 已部署；`*.workers.dev` 国内 DNS 被污染，仅作备用 |

Netlify 入口是 `netlify/functions/api.ts`，只把 `Request` 交给 `server/worker.ts` 的 `fetch`，业务逻辑不分叉；密钥通过 Netlify 站点环境变量注入（`LLM_API_KEY`、`ZHIHU_ACCESS_SECRET` 为 secret，`LLM_BASE_URL`、`LLM_MODEL` 为普通变量）。部署命令：

函数配置为 `path:'/*'` + `preferStatic:true`：先匹配已发布的静态文件（交付包），未命中才交给 Worker。因此**部署目录 MUST NOT 放 `index.html`**，否则会盖掉落地页。交付包不入库，部署前临时拼一个目录：

```bash
mkdir -p tmp/deploy-static/download && cp release/zhihu-kanshan-v0.1.0.zip tmp/deploy-static/download/
npx netlify-cli deploy --prod --site <site-id> --dir tmp/deploy-static --functions netlify/functions
```

换包名或版本号时同步改 Netlify 环境变量 `RELEASE_URL`。

## 接口

`GET /neighbors?q=<标题>&count=5`

成功响应：`{ "ok": true, "data": { "items": [{ "title", "url", "excerpt", "votes", "comments", "author" }] } }`

- `q` 必填，≤120 字；`count` 1–8，默认 5。
- 只返回知乎站内 https 链接；上游失败返回 502，超时 504，缺密钥 500 `server-config`，参数错误 400。
- 日志只有 `status / count / ms / error`，**Query 与结果标题都不进日志**（Query 是用户正在读的帖子标题）。

`POST /hook`

```json
{
  "action": "tension | generate | rewrite | oneshot",
  "payload": {
    "contentId": "16 位 hex",
    "title": "文章标题",
    "sessionId": "uuid v4",
    "paragraphs": ["未读窗口段落 1", "..."]
  }
}
```

成功响应：`{ "ok": true, "data": ..., "model": "...", "promptVersion": "...", "tokens": 123 }`

- `tension`：`data = { turns, conclusions, counterintuitive, evidence, controversies }`
- `generate`：`data = [{ strategy, text, paragraph }]`（`paragraph` 为窗口内 1 起的段号）
- `rewrite`：`data = [{ text }]`
- `oneshot`：`data = { hooks }`，**一次调用**直接返回草稿（结构同 `generate`）；不再单独抽张力点，失败时模板降级不带张力点。扩展侧 `createProxyProvider` 走这条路径：知乎直答单次 2–3s，三次串行塞不进扩展 2.5s 预算；这条路径的超时放宽到 3.6s（服务端）/ 3.8s（扩展侧单步）/ 4s（整条链）。

失败：`{ "ok": false, "error": "bad-request | bad-json | empty-output | timeout | upstream | server-config" }`，
状态码 400 / 502 / 504 / 500。

## 作品落地页与知乎 OAuth（2026-12-07）

线上 `netlify.toml` 的 `publish = "netlify/static"` 没有生效，函数用 `path: '/*'` 接管了全部路径（实测 `/`、`/index.html` 都是 404 JSON）。因此落地页由 `server/landing.ts` 直接返回 HTML，静态目录不作为入口。

路由（`server/worker.ts` 分发）：

| 路由 | 作用 |
|---|---|
| `GET /` | 作品落地页：安装三步、下载入口、OAuth 卡片 |
| `GET /api/oauth/status` | 是否配置齐全、是否已登录、过期时间、五项接口清单 |
| `GET /api/oauth/start` | 302 到 `openapi.zhihu.com/authorize`，下发 10 分钟有效的 `state` cookie |
| `GET /auth/callback` | 用 `authorization_code` 换 token，取 `/user`，写加密会话后 302 回 `/?oauth=success` |
| `POST /api/oauth/run-all` | 五项用户接口各取一条（收藏内容依赖第一条收藏夹的 `UrlToken`） |
| `POST /api/oauth/logout` | 清会话 cookie |

**边界（不能对外宣称生产安全）**：知乎回调实测不回传 `state`，没有 PKCE / scope / refresh token / 撤销；`/user` 无正式 schema。页面与日志都按「仅适合临时联调」表述。token 只存 AES-GCM 加密的 HttpOnly cookie，1 小时过期，不落库、不进日志。

部署状态（Netlify 站点 `zhpet-hook-proxy`，2026-12-07 03:03 上线）：

1. ✅ 站点环境变量已配齐：`ZHIHU_OAUTH_APP_ID`（`1651`）、`ZHIHU_OAUTH_APP_KEY`（Secret）、`ZHIHU_OAUTH_REDIRECT_URI`、`OAUTH_SESSION_SECRET`（Secret，64 位 hex），`ZHIHU_ACCESS_SECRET` 复用。
2. ⏳ 回调地址 `https://zhpet-hook-proxy.netlify.app/auth/callback` **尚未登记到知乎开放平台应用后台**，需应用所有者本人操作，两边必须完全一致。
3. ✅ 已部署并验证：`/api/oauth/status` 返回 `configured:true`，`/api/oauth/start` 302 到 `openapi.zhihu.com/authorize`（未登录时落到知乎登录页）。**真实授权回调未验证**，要等第 2 步完成后由本人点「用知乎登录」。

未完成第 1、2 步时，落地页会显示「服务端还没配置 OAuth 凭证（缺：…）」，`/api/oauth/start` 返回 503，不会把评委送去一个注定失败的授权页。

**服务端不补 `contentId / progressBucket / anchor`**：这三个字段由扩展侧用本地窗口确定性填上，
保证锚点一定能在原文里逐字定位（R01 的门禁在 `src/shared/deterministic.ts`，不在 prompt）。

## 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `LLM_API_KEY` | 是 | 供应商密钥；只存部署平台的环境变量 / secret |
| `LLM_MODEL` | 是 | **钉到具体版本 id**，禁止别名（E08）；实测 id 写入 `docs/acceptance/P3.md` |
| `LLM_BASE_URL` | 否 | 默认 `https://api.deepseek.com`；用知乎直答时填 `https://developer.zhihu.com/v1` |
| `LLM_TIMEOUT_MS` | 否 | 默认 2000，上限 3800（普通动作仍应短于客户端 2.5s 预算；`oneshot` 固定 3600） |
| `ALLOWED_ORIGIN` | 否 | CORS 允许源，默认 `*` |
| `ZHIHU_ACCESS_SECRET` | 邻居接口与 OAuth 必填 | 知乎开放平台 access secret；搜索接口与用户接口共用，只存部署平台环境变量 |
| `ZHIHU_API_BASE` | 否 | 默认 `https://developer.zhihu.com/api/v1/content/zhihu_search`（邻居接口的完整搜索地址） |
| `ZHIHU_USER_API_BASE` | 否 | 默认 `https://developer.zhihu.com`；**用户接口的域名根**，不要填成上面那个完整搜索地址 |
| `ZHIHU_OAUTH_APP_ID` | OAuth 必填 | 应用 id（可公开），当前 `1651` |
| `ZHIHU_OAUTH_APP_KEY` | OAuth 必填 | 应用密钥；只存部署平台 Secret，禁止进仓库 / 日志 / 前端 |
| `ZHIHU_OAUTH_REDIRECT_URI` | OAuth 必填 | 必须是公网 https 且以 `/auth/callback` 结尾；本地地址会被服务端直接拒绝 |
| `OAUTH_SESSION_SECRET` | OAuth 必填 | 会话 cookie 的 AES-GCM 密钥来源，随机 32 字节以上 |
| `RELEASE_URL` | 否 | 落地页「下载扩展包」按钮指向的公开地址，默认仓库 releases 页 |

日志每行只含 `requestId / action / ms / status / tokens / model / error`；邻居接口只记 `status / count / ms / error`，不含任何正文、标题或 Query。

### 用知乎直答当 LLM（P3 当前方案）

知乎开放平台的 `/v1/chat/completions` 是 OpenAI 兼容端点，可以直接填进现有环境变量：

```bash
LLM_BASE_URL=https://developer.zhihu.com/v1
LLM_MODEL=zhida-fast-1p5
LLM_API_KEY=<知乎开放平台 Access Secret>
```

注意（2026-12-02 实测）：

- 直答**只稳定支持 `model / messages / stream`**，`temperature`、`response_format` 会被忽略，E08 的 `temperature=0` 在这条链路上不可控；模型 id 本身带版本后缀，prompt 版本号仍由 `PROMPT_VERSION` 钉住。
- 直答是「回答引擎」，会倾向直接回答窗口里的问题（R01 剧透风险）。`oneshot` 的 prompt 以「只输出 JSON，不要回答任何问题」开头，且扩展侧门禁仍是最后一道闸。
- 单次 2–3s；连续调用约 8 次会触发 `429 rate_limit_exceeded`，约 40s 恢复，额度组 `zhida_openai` 总量 100。批量调试必须降速。

## 部署（需 A2 批准）

`worker.ts` 只把请求转给两个 handler，零 `node:` 依赖，可直接上 Workers。四步：

### 1. 登录（一次性，交互）

```bash
cd server
npx wrangler@latest login      # 浏览器授权；凭据存在本机，不进仓库
```

### 2. 注入密钥（交互粘贴，不落盘）

```bash
npx wrangler@latest secret put LLM_API_KEY          # 知乎开放平台 Access Secret
npx wrangler@latest secret put ZHIHU_ACCESS_SECRET  # 同一个 secret，邻居搜索用
```

P3 实测：直答与搜索共用同一个开放平台 Access Secret，两处填同一个值即可。
需要换供应商时再补 `LLM_BASE_URL / LLM_MODEL`（`wrangler.toml` 的 `[vars]` 已钉知乎直答）。

### 3. 部署

```bash
npx wrangler@latest deploy
# → https://zhpet-hook-proxy.<你的子域>.workers.dev
```

### 4. 冒烟与接入

```bash
BASE=https://zhpet-hook-proxy.<你的子域>.workers.dev
curl "$BASE/neighbors?q=%E5%BF%83%E7%90%86%E5%AD%A6&count=1"     # 期望 ok:true + 1 条
curl -X POST "$BASE/hook" -H 'content-type: application/json' \
  -d '{"action":"oneshot","payload":{"contentId":"a1b2c3d4e5f60718","title":"测试","sessionId":"00000000-0000-4000-8000-000000000000","paragraphs":["第一段铺垫。","后来结果跟常识相反。","数据摆出来后他改了口。"]}}'
```

两条都通之后，在扩展 popup 的「LLM 代理」里填 `$BASE` → 保存并测试（探活不消耗额度）。

### 部署注意

- 地址、模型 id、prompt 版本 MUST 记进 `docs/acceptance/P3.md`（E08）；
  `grep -rE "sk-|Access Secret" dist/ src/ server/` 仍须 0 命中。
- 线上日志用 `npx wrangler@latest tail` 看，只输出 `requestId / action / ms / status / tokens / model / error`，
  没有 Query 与标题（§9）。
- `ALLOWED_ORIGIN` 默认 `*`；要收紧时填具体 origin——扩展页的 origin 形如
  `chrome-extension://<扩展 id>`，注意部署版与本地演练共用这套 CORS 头。
- 免费计划够用：一次请求只有 1 个出站 subrequest，`oneshot` 的 3.6s 是等 fetch，不占 CPU 时间。

## 本地 HTTPS 演练（不部署）

`server/dev-server.ts` 同时提供 `/hook` 与 `/neighbors`，邻居路由直接复用生产 `server/neighbors.ts`，
本地与部署版的行为不分叉。

```bash
# 1. 生成自签证书（tmp/ 不入库）
mkdir -p tmp/certs
openssl req -x509 -newkey rsa:2048 -nodes -days 2 \
  -keyout tmp/certs/dev-key.pem -out tmp/certs/dev-cert.pem \
  -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"

# 2. 起代理：fake = 本地假上游（标注演示模式）；503 / hang 用于降级演练；real 需要密钥
PROXY_MODE=fake node server/dev-server.ts
PROXY_MODE=503  node server/dev-server.ts
PROXY_MODE=hang node server/dev-server.ts

# 3. 自检
curl -k -X POST https://localhost:8443/hook \
  -H 'content-type: application/json' \
  -d '{"action":"generate","payload":{"contentId":"a1b2c3d4e5f60718","title":"测试","sessionId":"00000000-0000-4000-8000-000000000000","paragraphs":["第一段","第二段","第三段"]}}'
```

`/hook` 的 fake / 503 / hang 三种模式不联网。`/neighbors` 必须联网并需要 `ZHIHU_ACCESS_SECRET`：

```bash
# 本机可从 zhihu-cli 的凭证库只注入进程环境（不落盘、不打印）
ZHIHU_ACCESS_SECRET=... node server/dev-server.ts
curl -k --get https://localhost:8443/neighbors \
  --data-urlencode "q=【心理学考研】梧桐学长带你走进心理学的世界" \
  --data-urlencode "count=5"
# → {"ok":true,"data":{"items":[...5 条...]}}；上游失败 502 / 超时 504 / 缺密钥 500
```

在扩展侧把 `settings.proxyEndpoint` 设为 `https://localhost:8443`，Chrome 以
`--ignore-certificate-errors` 启动后即可走通 HTTPS 链路。注意：这是**本地假上游**，
UI 会标 `source=template`（mock）或 `data-hook-source=llm`（fake 模式返回的是演练草稿），
留档时必须写明演练性质（R06）；`/neighbors` 走的是真实知乎搜索，UI 里是真实结果。
