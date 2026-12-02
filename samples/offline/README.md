# 离线快照（T5-5）

刻意不依赖知乎线上页面：线上改版或 A/B 变体会直接毁掉录制，`selectors.ts` 再健壮也不该赌这个。

## 文件

| 文件 | 对应地址 | 类型 |
|---|---|---|
| `answer-111111111.html` | `https://www.zhihu.com/question/400000001/answer/111111111` | 回答页（`.AnswerItem` + `data-zop`） |
| `column-700000001.html` | `https://zhuanlan.zhihu.com/p/700000001` | 专栏页（`.Post-RichTextContainer`） |
| `column-700000002.html` | `https://zhuanlan.zhihu.com/p/700000002` | 专栏页（历史题材） |

三篇都是演示内容，结构与线上一致：标题、话题分区、正文容器、段落块（`p` / `h2`），字数均超过 800、段落数超过 3，能通过 1-9 的注入判定。

## 怎么跑（断网可用）

```bash
# 1) 起本地 HTTPS 演练服务（自签证书自动生成在 tmp/offline-certs/）
node scripts/serve-offline.mjs            # https://127.0.0.1:8443

# 2) 启动带扩展的 Chrome：把知乎域名解析到本机，并忽略自签证书
chrome --user-data-dir=tmp/chrome-offline-prof \
  "--load-extension=dist" \
  "--host-resolver-rules=MAP www.zhihu.com 127.0.0.1:8443, MAP zhuanlan.zhihu.com 127.0.0.1:8443" \
  --ignore-certificate-errors \
  "https://www.zhihu.com/question/400000001/answer/111111111"
```

注意：

- `--host-resolver-rules` 只影响这一份 `--user-data-dir`，日常浏览器不受影响。
- 演练服务只监听 `127.0.0.1`，不需要联网；断网状态下同样能打开。
- 演示模式与四个开关在 popup 里；离线快照里也能用（演示模式不访问网络）。
- 快照里没有知乎的图片与脚本，页面样式是内联的最小集合，这是刻意的：要验的是解析、桌宠、引子、足迹，不是站点还原度。
