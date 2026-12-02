// Shadow DOM 宿主。E02：挂 documentElement，避免祖先 transform/filter 让 fixed 失效。

export const HOST_ID = 'zhpet-host';

// :host{all:initial} 会清掉继承值，字体与颜色必须显式补回。
const HOST_CSS = `
  :host {
    all: initial;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    color: #1f2329;
  }
`;

export interface HostHandle {
  element: HTMLElement;
  shadow: ShadowRoot;
  root: HTMLElement;
  destroy(): void;
}

export function mountHost(): HostHandle {
  const element = document.createElement('div');
  element.id = HOST_ID;
  // 冷启动取数（5-3）：宿主挂上的时刻相对 navigationStart，验收脚本直接读，不靠人眼估
  element.dataset.mountedAt = performance.now().toFixed(1);
  // 布局放 inline：页面里针对 div 的样式优先级高于 :host，inline 才稳。
  element.style.cssText =
    'position:fixed;right:24px;bottom:96px;z-index:2147483647;pointer-events:none;';

  const shadow = element.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = HOST_CSS;

  const root = document.createElement('div');
  root.id = 'zhpet-root';

  shadow.append(style, root);
  document.documentElement.appendChild(element);

  return {
    element,
    shadow,
    root,
    destroy() {
      element.remove();
    },
  };
}
