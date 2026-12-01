# P4 证据 · 足迹宇宙（2026-12-02）

原始取数由本地 CDP 脚本生成（脚本在 `tmp/`，临时不入库）。Chrome 151，`dist/` 为 `npm run build` 产物，干净 profile。

## 文件

| 文件 | 内容 |
|---|---|
| `p4-normal.json` | 3D 首开：空状态、灌演示数据、`?demo=1` 首帧、选中详情、帧率、longtask、切 2D、console |
| `p4-normal-{empty,demo,stage,detail,2d}.png` | 对应的五张截图 |
| `p4-nowebgl.json` / `p4-nowebgl-*.png` | `--disable-webgl --disable-webgl2` 下的自动降级与首帧 |
| `p4-data.json` | 3 篇真实文章（LLM / 知乎产品改进 / 心理学）各读 45s 的会话记录、分区与计时 |
| `p4-misc.json` | 14 天清理前后 key、存储字节、断网渲染 |
| `p4-offline.png` | 断网打开足迹页 |
| `p4-neighbors.json` / `p4-neighbors.png` | 真实脚印 + 本地 HTTPS 演练服务（底层 `zhihu-cli`）返回 5 条邻居 |

## 复现要点

1. `npm run build`，Chrome 以 `--enable-unsafe-extension-debugging` 启动，用 CDP `Extensions.loadUnpacked` 加载 `dist/`。
2. 足迹页：`chrome-extension://<id>/dashboard/index.html`；演示视图加 `?demo=1`（先点一次「灌入演示数据」）。
3. 首帧：`Page.navigate` 后等 2s，读 `window.__zhpetDash.readyAt`（`performance.now()`，首帧后两个 rAF 落值）。
4. 帧率：页面内连续 2s 计 rAF 帧数；longtask 用 `PerformanceObserver`。
5. 断网：`Network.emulateNetworkConditions { offline: true }` 后重新导航。
6. 降级：Chrome 启动参数加 `--disable-webgl --disable-webgl2`，看徽标是否为「Canvas 2D 降级」。
7. 邻居：本地 HTTPS 演练服务把 `zhihu-cli search zhihu --query <标题>` 的输出映射成 `{ok:true,data:{items}}`；扩展 `settings.proxyEndpoint` 指向它，Chrome 加 `--ignore-certificate-errors`。

## 边界说明

- 邻居证据里的「真实结果」来自知乎搜索开放接口（经 `zhihu-cli`），但**没有走 `server/neighbors.ts` 的部署实例**；服务端映射与错误码只有单测覆盖。正式部署后需按同法重跑一遍。
- 帧率为本机 144Hz 屏幕的 rAF 统计，不等于 DevTools Performance 的人工判定；4-3 仍标记「待人工复核」。
- `p4-misc.json` 里的 `consoleErrors` 是知乎页面自身广告 SDK 的报错（`qzs.gdtimg.com`），不是扩展代码；扩展自有 console 在 3D / 2D / 断网三种打开方式下均为 0 error。
