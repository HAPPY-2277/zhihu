# 看山伴读 · 封面图

两张宣传封面，用于黑客松活动广场、参赛帖配图、演示视频片头。

| 文件 | 尺寸 | 用途 |
|---|---|---|
| `cover-1920x1080.png` | 1920×1080（16:9） | 活动页头图、视频封面、PPT 首页 |
| `cover-1080x1440.png` | 1080×1440（3:4） | 知乎想法 / 帖子配图（竖版占屏更大） |

## 画面要素

- 主标题「看山伴读」，前缀标签标明组别（知乎黑客松 S3 · 赛道二 · AI × 陪伴与交互）。
- 钩子文案「读到 37%，你关了页面。」——直接取自 `docs/promo/idea-post.md` 的主帖首句。
- 引子气泡：「哎，你这会儿走，后面那段把前面的结论给推翻了。」——`docs/plan.md` §2.3 正例原句，未改写成营销腔。
- 刘看山：`assets/liukanshan/打招呼_4秒_320x320_20fps_透明.gif` 的首帧，水平镜像使其面向文案，未调色、未拉伸变形。
- 右上进度示意：`引子窗口 30%–70%`，对应产品的触发区间。
- 底部三个参数：每篇 ≤2 次 / 30 分钟冷却 / 随时能关，回应「会不会很烦」。封面未出现任何效果提升类百分比（R05）。

## 复现与改文案

源文件在 `src/`，纯 HTML + CSS，无外部依赖（字体走系统 `Microsoft YaHei`）：

```bash
# 改完 src/*.html 里的文字后重新出图（Chrome 路径按本机调整）
chrome --headless=new --hide-scrollbars --font-render-hinting=none \
  --force-color-profile=srgb --force-device-scale-factor=1 \
  --window-size=1920,1080 \
  --screenshot=cover-1920x1080.png \
  file:///<仓库绝对路径>/docs/promo/cover/src/cover-1920x1080.html
```

竖版把 `--window-size` 换成 `1080,1440`、文件名换成 `cover-1080x1440` 即可。

`src/ks-greeting.png` 是从 GIF 导出的透明首帧（320×320，RGBA）。要换姿态，用同样的方式从 `assets/liukanshan/` 里取：

```bash
# 页面里只放一张 GIF，body 透明，窗口与 GIF 同尺寸
chrome --headless=new --default-background-color=00000000 \
  --window-size=320,320 --screenshot=out.png page.html
```

## 注意

- 画面里的中文全部是 HTML 文本，不是模型生成的字，改字不会出现乱码或错笔。
- 文案若调整，保持「不承诺效果、不夸大」的口径：37% 是阅读进度锚点，不是留存或完读率数据。
