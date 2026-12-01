# T3-3 七步流水线 · 机器取数（2026-12-01）

> 判定方式：【自动】+ 真实页面实测。原始 JSON：`docs/evidence/P3/hook-pipeline-machine-2026-12-01.json`
> 通道：本地 mock provider（`mock-local-v1`，未配置代理），因此本文件只能证明**链路与门禁成立**，
> 不能证明真实模型的生成延迟与文案质量（3-3 / 3-4 / 3-5 仍待密钥与人工盲评）。

## 1. 环境

| 项 | 值 |
|---|---|
| 浏览器 | Chrome/151.0.7922.109（有头，`--user-data-dir=tmp/chrome-p3`，`Extensions.loadUnpacked` 加载 `dist/`） |
| 页面 | `https://zhuanlan.zhihu.com/p/713794852`（登录态，专栏长文，正文 158 段） |
| 构建 | `npm run build` 全量；`dist/content.js` 34942 B（34.1 KiB / gzip 13653 B） |
| provider | `mock-local-v1`，`source=template`（未配置 `settings.proxyEndpoint`） |
| 触发方式 | 脚本滚到目标位置 → 快速滚回顶部（rewind）/滚到底（bottom）→ 主世界派发 `mousemove` + 80ms 后 `mouseout(y=0, relatedTarget=null)` |
| 判定口径 | 宿主 `data-hook-*` 出现 `hookSource` 才算真出引子；不拿 greet/working 占位气泡充数 |

## 2. 三次触发（同一篇文章、三个进度点）

| # | 位置 | 触发时 reader 进度 | 产出文案 | 端到端 | source | degrade | 切片窗口 |
|---|---|---|---|---|---|---|---|
| 1 | 滚到 55% 再回顶 | 0.330（桶 3） | 还剩七成没看，后头那段把前头的话拧了个弯。 | **92 ms** | template | 无 | 段落 0..107 |
| 2 | 滚到 80% 再回顶 | 0.480（桶 4） | 还剩五成，后头有个转折，你先别急着走。 | **88 ms** | template | 无 | 段落 0..131 |
| 3 | 滚到底 | 1.000（桶 10） | 还剩一成，后头有个转折，你先别急着走。 | **91 ms** | template | 无 | 段落 0..157 |

- 三条文案互不相同（`distinctTexts = 3`），且三条都出现在页面上（`distinctBubbleTexts = 3`）——这是 T3-3 的完成信号「单篇文章三个进度产出三条内容不同的钩子」。
- 三次的未读窗口上界不同（107 / 131 / 157 段），指向的后文确实换了位置。
- 注：进度 0.33 / 0.48 而不是 0.55 / 0.80，是 reader 的 `0.6×滚动 + 0.4×已读字符` 加权结果，滚动后没有停留阅读时已读分量为 0，属既有规格（`docs/contracts.md` §1.3），不是本次回归。

## 3. 每步耗时（`data-hook-steps` 原样读出）

```
slice:0, cache!:0, tension:0, generate:0, schema:0, gate:0, rewrite:0
```

七步独立计时的读数都是 0–1ms：mock provider 是同步返回的内存函数，这一步只能说明「计时管线接通」，
说明不了模型延迟。真实延迟要等 T3-2 代理上线后按 3-3 的 30 次调用重测。

## 4. 控制台（自有代码）

三页各两条，无 error、无 warning、无异常：

```
info: [zhpet] 未配置代理或处于演示模式，引子由本地模板产出（source=template）
debug: [zhpet-hook] cache 0ms miss
```

## 5. 本轮机器测试发现并修掉的两个真问题

1. **气泡被占位文本盖掉**：`renderPet` 只在 `machine.state === 'hook'` 时显示引子，但 GIF 有 1.5s 最短驻留，
   生成完成时状态还是 `working`，于是气泡显示「让我琢磨琢磨」。实测表现是「数据层有引子、页面看不见」。
   改为「有引子且状态为 working/hook 就优先上屏」，`hook-shown` 延迟到最短驻留结束后再发。
2. **上甩速度算成 0**：`mousemove` 与 `mouseout` 同帧派发时 `pointerSpeed` 的 `dt ≤ 0` 直接返回 0，
   mouseout 这条硬信号丢失，只有 0.30 分不触发。机器脚本里两次事件间隔 80ms 后正常；
   真实用户手里不会同帧，但这条写进证据，免得下次又以为是意图层坏了。

## 6. 诚实边界（未验证项）

- 3-3 的「30 次真实调用 P95 ≤3s」：**未测**，无真实 provider（A1/A2 未批）。
- 缓存命中 ≤200ms：单测覆盖了命中路径（第二次 `cached=true`、provider 不再调用），**真实页面第二次触发未测**（意图层 30s 冷却，需等冷却或换页）。
- 3-8 的三场景（断网 / 503 / 超时）：单测已构造（超时用假定时器、异常用抛错 provider），**代理未部署，未做真实断网演练**。
- 3-11 真实请求体抓包：代理未部署，目前只有单测断言「请求体仅四键」。
- 3-4 / 3-5 的 30 条人工盲评：需要真实模型产出，仍缺。
