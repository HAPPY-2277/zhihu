/**
 * 作品落地页（黑客松提交的「可运行体验链接」）。
 *
 * 为什么由 Worker 直接返回 HTML：线上 `netlify.toml` 的 `publish` 目录没有生效，
 * 函数用 `path: '/*'` 接管了全部路径（实测 `/`、`/index.html` 都是 404 JSON），
 * 所以页面只能从服务端吐出，静态目录不作为入口。
 *
 * 页面不做任何自动登录，登录必须由评委点按钮发起；未配置服务端凭证时只显示原因，不假装可用。
 */

export const REPO_URL = 'https://github.com/HAPPY-2277/zhihu';

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderLandingPage(env: Record<string, string | undefined>): string {
  const releaseUrl = env.RELEASE_URL?.trim() || `${REPO_URL}/releases/latest`;
  const title = '看山伴读 · 知乎黑客松 S3';
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(title)}</title>
<style>
  :root { color-scheme: light; --ink:#1b1f24; --muted:#5b6570; --line:#e3e6ea; --brand:#0b6bcb; --bg:#fbfcfd; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:16px/1.75 system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; }
  main { max-width: 46rem; margin: 0 auto; padding: 3rem 1.25rem 4rem; }
  h1 { font-size: 1.9rem; line-height:1.3; margin:0 0 .5rem; letter-spacing:-.01em; }
  .lede { color:var(--muted); margin:0 0 2rem; }
  h2 { font-size:1.05rem; margin:2.5rem 0 .75rem; padding-bottom:.4rem; border-bottom:1px solid var(--line); }
  p { margin:.6rem 0; }
  ol, ul { margin:.6rem 0; padding-left:1.4rem; }
  li { margin:.3rem 0; }
  code { background:#eef1f5; border-radius:4px; padding:.1em .35em; font-size:.9em; }
  .cta { display:inline-block; margin:.4rem .6rem .4rem 0; padding:.7rem 1.15rem; border-radius:8px; background:var(--brand); color:#fff; text-decoration:none; font-weight:600; }
  .cta.ghost { background:#fff; color:var(--ink); border:1px solid var(--line); }
  .card { border:1px solid var(--line); background:#fff; border-radius:12px; padding:1.1rem 1.25rem; margin:1rem 0; }
  .row { display:flex; gap:.6rem; align-items:baseline; padding:.45rem 0; border-bottom:1px dashed var(--line); font-size:.94rem; }
  .row:last-child { border-bottom:0; }
  .tag { flex:0 0 4.6rem; font-weight:600; }
  .tag.success { color:#0a7b3e; } .tag.empty { color:#8a6d1f; } .tag.error { color:#b3261e; }
  .muted { color:var(--muted); font-size:.9rem; }
  .warn { border-left:3px solid #d9a521; background:#fffaf0; padding:.7rem .9rem; border-radius:0 8px 8px 0; font-size:.92rem; }
  footer { margin-top:3rem; padding-top:1rem; border-top:1px solid var(--line); color:var(--muted); font-size:.86rem; }
  a { color:var(--brand); }
</style>
</head>
<body>
<main>
  <h1>看山伴读</h1>
  <p class="lede">知乎长文陪你读到中间。读到 30%–70% 时，刘看山桌宠递上一句<b>锚定原文、不剧透</b>的引子；想离开这篇时，它会拦一下，用后文原话问你要不要真的走。</p>

  <a class="cta" href="${esc(releaseUrl)}">下载扩展包（9.9 MB）</a>
  <a class="cta ghost" href="${esc(REPO_URL)}">看代码仓库</a>

  <h2>三步装上</h2>
  <ol>
    <li>下载上面的 zip，解压到一个固定目录（解压后不要再移动）。</li>
    <li>Chrome 打开 <code>chrome://extensions</code>，右上角开启「开发者模式」。</li>
    <li>点「加载已解压的扩展程序」，选解压出来的 <code>dist/</code> 目录。然后打开任意一篇知乎长文/专栏。</li>
  </ol>
  <p class="muted">需要 Chrome 120+；扩展离线可用，断网时引子会降级为本地模板并带「［演示］」前缀，不会白屏。</p>

  <h2>用知乎账号登录（OAuth）</h2>
  <div class="card" id="oauth">
    <div id="status" class="muted">正在检查授权状态…</div>
    <p><a class="cta" href="/api/oauth/start">用知乎登录</a><a class="cta ghost" href="#" id="run">读取我的创作 / 关注 / 收藏</a><a class="cta ghost" href="#" id="logout">退出</a></p>
    <div id="results"></div>
  </div>
  <div class="warn">
    这一块是<b>黑客松联调</b>，不是生产级登录：知乎回调实测不回传 <code>state</code>，也没有 PKCE、refresh token 和撤销接口；token 只加密存在 HttpOnly cookie 里，1 小时过期。评委点按钮前不会发生任何授权。
  </div>

  <h2>它做了什么</h2>
  <ul>
    <li><b>引子不剧透</b>：切片 → 张力点 → 生成 → 确定性门禁（锚定 / 剧透 / 去重 / 长度）→ 改写 → 缓存 → 降级，七步。</li>
    <li><b>离开守护</b>：点文中链接时先把跳转按住，你还在原文；切走窗口 0.9 秒后弹出 520×400 小窗，用后文原话问你走不走。</li>
    <li><b>足迹宇宙</b>：读过的帖子变成星球，停留越久半径越大，完读率越高越亮。</li>
  </ul>

  <footer>
    知乎黑客松 S3 · 赛道二「AI × 陪伴与交互」｜代码 <a href="${esc(REPO_URL)}">${esc(REPO_URL.replace('https://', ''))}</a>
  </footer>
</main>
<script>
(function () {
  var statusEl = document.getElementById('status');
  var resultsEl = document.getElementById('results');
  var params = new URLSearchParams(location.search);

  function text(node, value) { node.textContent = value; }

  function renderResults(results) {
    resultsEl.textContent = '';
    (results || []).forEach(function (item) {
      var row = document.createElement('div');
      row.className = 'row';
      var tag = document.createElement('span');
      tag.className = 'tag ' + item.status;
      text(tag, item.status === 'success' ? '有数据' : item.status === 'empty' ? '空' : '失败');
      var body = document.createElement('span');
      var title = item.item ? (item.item.Title || item.item.Name || item.item.QuestionTitle || '') : '';
      text(body, item.name + '：' + (title || item.message || ''));
      row.appendChild(tag); row.appendChild(body);
      resultsEl.appendChild(row);
    });
  }

  function refresh() {
    return fetch('/api/oauth/status', { headers: { accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (params.get('oauth') === 'error') {
          text(statusEl, '授权没有完成（' + (params.get('reason') || 'unknown') + '），可以重试。');
        } else if (!data.configured) {
          text(statusEl, '服务端还没配置 OAuth 凭证（缺：' + (data.missing || []).join('、') + '），这一块暂时不可用。');
        } else if (data.authorized) {
          var who = data.profile && data.profile.name ? data.profile.name : '已授权账号';
          text(statusEl, '已登录：' + who + (data.stateVerified === false ? '（回调未回传 state，仅适合临时联调）' : '') + '；' + data.expiresAt + ' 前有效。');
        } else {
          text(statusEl, '未登录。点下面的按钮会跳到知乎授权页，最终确认需要你本人点击。');
        }
      })
      .catch(function () { text(statusEl, '状态接口不可达。'); });
  }

  document.getElementById('run').addEventListener('click', function (event) {
    event.preventDefault();
    resultsEl.textContent = '';
    fetch('/api/oauth/run-all', { method: 'POST' })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, body: j }; }); })
      .then(function (out) {
        if (!out.ok) { text(statusEl, '读取失败：' + (out.body.error || '未知')); return; }
        renderResults(out.body.results);
      })
      .catch(function () { text(statusEl, '读取失败：网络不可达。'); });
  });

  document.getElementById('logout').addEventListener('click', function (event) {
    event.preventDefault();
    fetch('/api/oauth/logout', { method: 'POST' }).then(function () { resultsEl.textContent = ''; refresh(); });
  });

  refresh();
})();
</script>
</body>
</html>
`;
}
