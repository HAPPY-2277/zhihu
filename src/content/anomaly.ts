/**
 * 异常态提示卡（T5-1 / 验收 5-1）。
 *
 * 六类失败里有四类发生在页面侧：正文解析失败、代理超时、模型额度耗尽、没有可用引子。
 * 早先这四种全部沉到 console 或者干脆什么都不显示，用户只看到桌宠不动——
 * 「安静地坏掉」比报错更难查。因此这里统一成一张卡：一句人话说明 + 一个明确的重试入口。
 *
 * 为什么单独挂宿主而不是塞进桌宠宿主：正文解析失败时桌宠根本不会挂载（1-9），
 * 提示卡必须能在「没有桌宠」的页面上独立出现。
 */
export type FailureKind = 'parse' | 'timeout' | 'quota' | 'empty';

export interface FailureCopy {
  title: string;
  body: string;
  retry: string;
}

/** 文案只描述发生了什么、能做什么，不解释内部实现；语气与刘看山一致（北方口音、不油腻） */
export function failureCopy(kind: FailureKind): FailureCopy {
  switch (kind) {
    case 'parse':
      return {
        title: '这篇的正文没认出来',
        body: '可能是页面结构变了，也可能正文还没渲染完。重新解析一次试试，不行就刷新页面。',
        retry: '重新解析',
      };
    case 'timeout':
      return {
        title: '模型那边慢了点',
        body: '等超时了，先给你一条短的兜着。要不要再要一条？',
        retry: '再要一条',
      };
    case 'quota':
      return {
        title: '引子的额度用完了',
        body: '先给了你一条模板版。额度恢复后再试；也可以在面板里换成本地模板。',
        retry: '再试一次',
      };
    case 'empty':
      return {
        title: '这会儿没找到合适的话头',
        body: '后文那一段要么太短，要么没通过门禁。往下多读两段再试。',
        retry: '再试一次',
      };
  }
}

const FAILURE_HOST_ID = 'zhpet-failure-host';

const FAILURE_CSS = `
  :host {
    all: initial;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  }
  .zhpet-failure {
    position: fixed;
    right: 24px;
    /* 桌宠 top 距底 224、气泡再往上约 60：卡片要落在气泡之上，否则两块叠一起谁也看不清 */
    bottom: 300px;
    width: min(300px, calc(100vw - 48px));
    box-sizing: border-box;
    padding: 12px 14px;
    border-radius: 14px;
    border: 1px solid #f2d5a8;
    background: #fffdf7;
    color: #1f2329;
    font-size: 13px;
    line-height: 1.6;
    box-shadow: 0 12px 36px rgba(15, 23, 42, 0.2);
    pointer-events: auto;
  }
  .zhpet-failure h2 {
    margin: 0 0 4px;
    font-size: 13px;
    font-weight: 600;
  }
  .zhpet-failure p {
    margin: 0 0 10px;
    color: #4b5563;
  }
  .zhpet-failure-actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }
  .zhpet-failure button {
    padding: 5px 12px;
    border-radius: 8px;
    border: 1px solid #d0d5dd;
    background: #ffffff;
    color: #1f2329;
    font-size: 12px;
    cursor: pointer;
  }
  .zhpet-failure button[data-primary] {
    border-color: #1f6feb;
    background: #1f6feb;
    color: #ffffff;
  }
  @media (max-width: 1440px) {
    .zhpet-failure {
      right: 16px;
      bottom: 272px;
    }
  }
`;

export interface FailureShowOptions {
  /** 追加一句具体现象，如「有效段落 0」；不给就只显示通用文案 */
  detail?: string;
  onRetry(): void;
  onDismiss?(): void;
}

export interface FailureLayer {
  show(kind: FailureKind, options: FailureShowOptions): void;
  hide(): void;
  current(): FailureKind | null;
  destroy(): void;
}

export function createFailureLayer(doc: Document): FailureLayer {
  let host: HTMLElement | null = null;
  let card: HTMLElement | null = null;
  let shown: FailureKind | null = null;
  let timer = 0;

  function ensureHost(): HTMLElement {
    if (host) return host;
    host = doc.createElement('div');
    host.id = FAILURE_HOST_ID;
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483646;pointer-events:none;';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = doc.createElement('style');
    style.textContent = FAILURE_CSS;
    shadow.append(style);
    doc.documentElement.appendChild(host);
    return host;
  }

  function hide(): void {
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
    card?.remove();
    card = null;
    shown = null;
  }

  function show(kind: FailureKind, options: FailureShowOptions): void {
    // 同一个失败反复出现（200ms 轮询会重复通知）时只留一张卡，避免叠成一面墙
    if (shown === kind) return;
    hide();
    const copy = failureCopy(kind);
    const root = ensureHost().shadowRoot;
    if (!root) return;

    const element = doc.createElement('section');
    element.className = 'zhpet-failure';
    element.dataset.kind = kind;
    element.setAttribute('role', 'alertdialog');
    element.setAttribute('aria-label', copy.title);

    const title = doc.createElement('h2');
    title.textContent = copy.title;
    const body = doc.createElement('p');
    body.textContent = options.detail ? `${copy.body}（${options.detail}）` : copy.body;

    const actions = doc.createElement('div');
    actions.className = 'zhpet-failure-actions';

    const retry = doc.createElement('button');
    retry.type = 'button';
    retry.dataset.primary = 'true';
    retry.dataset.action = 'retry';
    retry.textContent = copy.retry;
    retry.addEventListener('click', () => {
      hide();
      options.onRetry();
    });

    const dismiss = doc.createElement('button');
    dismiss.type = 'button';
    dismiss.dataset.action = 'dismiss';
    dismiss.textContent = '知道了';
    dismiss.addEventListener('click', () => {
      hide();
      options.onDismiss?.();
    });

    actions.append(dismiss, retry);
    element.append(title, body, actions);
    root.append(element);
    card = element;
    shown = kind;

    // 30s 后自动收起：留着不碍事，但也别一直占着页面角落
    timer = setTimeout(hide, 30_000) as unknown as number;
  }

  return {
    show,
    hide,
    current: () => shown,
    destroy() {
      hide();
      host?.remove();
      host = null;
    },
  };
}
