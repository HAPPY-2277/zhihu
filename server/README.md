# 代理服务（server/）

最小 `/hook` 与 `/neighbors` 两个端点：

- `/hook`：接收扩展出站的四字段载荷（`contentId / title / sessionId / paragraphs`），调用 OpenAI 兼容的 LLM，返回结构化草稿。
- `/neighbors`：用帖子标题调知乎搜索开放接口，返回「知识图谱邻居」（只透出公开展示字段）。

**密钥只在服务端环境变量里**，仓库与扩展产物中零命中。

## 接口

`GET /neighbors?q=<标题>&count=5`

成功响应：`{ "ok": true, "data": { "items": [{ "title", "url", "excerpt", "votes", "comments", "author" }] } }`

- `q` 必填，≤120 字；`count` 1–8，默认 5。
- 只返回知乎站内 https 链接；上游失败返回 502，超时 504，缺密钥 500 `server-config`，参数错误 400。
- 日志只有 `status / count / ms / error`，**Query 与结果标题都不进日志**（Query 是用户正在读的帖子标题）。

`POST /hook`

```json
{
  "action": "tension | generate | rewrite",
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

失败：`{ "ok": false, "error": "bad-request | bad-json | empty-output | timeout | upstream | server-config" }`，
状态码 400 / 502 / 504 / 500。

**服务端不补 `contentId / progressBucket / anchor`**：这三个字段由扩展侧用本地窗口确定性填上，
保证锚点一定能在原文里逐字定位（R01 的门禁在 `src/shared/deterministic.ts`，不在 prompt）。

## 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `LLM_API_KEY` | 是 | 供应商密钥；只存部署平台的环境变量 / secret |
| `LLM_MODEL` | 是 | **钉到具体版本 id**，禁止别名（E08）；实测 id 写入 `docs/acceptance/P3.md` |
| `LLM_BASE_URL` | 否 | 默认 `https://api.deepseek.com` |
| `LLM_TIMEOUT_MS` | 否 | 默认 2000，上限 2400（必须短于客户端 2.5s 预算） |
| `ALLOWED_ORIGIN` | 否 | CORS 允许源，默认 `*` |
| `ZHIHU_ACCESS_SECRET` | 邻居接口必填 | 知乎搜索开放接口的 access secret；只存部署平台环境变量 |
| `ZHIHU_API_BASE` | 否 | 默认 `https://developer.zhihu.com/api/v1/content/zhihu_search` |

日志每行只含 `requestId / action / ms / status / tokens / model / error`；邻居接口只记 `status / count / ms / error`，不含任何正文、标题或 Query。

## 部署（需 A2 批准，当前未部署）

Cloudflare Workers：

```bash
cd server
npx wrangler secret put LLM_API_KEY   # 交互式输入，不落盘
npx wrangler deploy
```

`wrangler.toml` 里只放 `LLM_BASE_URL / LLM_MODEL` 等非敏感变量。部署后把地址填入扩展
`settings.proxyEndpoint`（`chrome.storage.local`），并在 `docs/acceptance/P3.md` 记录地址、模型 id、prompt 版本。

## 本地 HTTPS 演练（不部署、不联网）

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

在扩展侧把 `settings.proxyEndpoint` 设为 `https://localhost:8443`，Chrome 以
`--ignore-certificate-errors` 启动后即可走通 HTTPS 链路。注意：这是**本地假上游**，
UI 会标 `source=template`（mock）或 `data-hook-source=llm`（fake 模式返回的是演练草稿），
留档时必须写明演练性质（R06）。
