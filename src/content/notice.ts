// 首次使用告知卡（plan §6 T2-7 / §0.7 data_boundary）。
// 文案 MUST 与 §0.7 逐项一致：只写「做什么 / 出站什么 / 怎么关」，不夸大也不省略出站事实。
export interface NoticeHandlers {
  /** 不再显示：只关掉这张卡，桌宠继续工作 */
  onAck(): void;
  /** 停用：关桌宠并停止注入 */
  onDisable(): void;
}

export interface NoticeHandle {
  element: HTMLElement;
  destroy(): void;
}

export function createNotice(doc: Document, handlers: NoticeHandlers): NoticeHandle {
  const element = doc.createElement('section');
  element.className = 'zhpet-notice';
  element.setAttribute('role', 'dialog');
  element.setAttribute('aria-label', '看山伴读使用说明');

  const title = doc.createElement('h2');
  title.textContent = '先说清楚三件事';

  const list = doc.createElement('dl');

  const rows: ReadonlyArray<readonly [string, string]> = [
    [
      '做什么',
      '你在知乎读长文读到中段时，让刘看山递一个锚定原文、不剧透的引子，帮你把注意力接住。',
    ],
    [
      '出站什么',
      '只发未读窗口的纯文本段落、文章标题、正文标识哈希、匿名会话 id（随机生成，不绑定账号）。不发身份、昵称、头像、Cookie、评论、浏览历史，也不发完整正文。',
    ],
    [
      '怎么关',
      '随时在扩展面板关掉桌宠；下面点「停用」立刻停止注入。足迹只存本机，默认留 14 天，可一键清空。',
    ],
  ];

  for (const [term, desc] of rows) {
    const dt = doc.createElement('dt');
    dt.textContent = term;
    const dd = doc.createElement('dd');
    dd.textContent = desc;
    list.append(dt, dd);
  }

  const actions = doc.createElement('div');
  actions.className = 'zhpet-notice-actions';

  const ack = doc.createElement('button');
  ack.type = 'button';
  ack.textContent = '不再显示';
  ack.dataset.primary = 'true';
  ack.addEventListener('click', () => {
    handlers.onAck();
    element.remove();
  });

  const disable = doc.createElement('button');
  disable.type = 'button';
  disable.textContent = '停用';
  disable.addEventListener('click', () => {
    handlers.onDisable();
    element.remove();
  });

  actions.append(disable, ack);
  element.append(title, list, actions);

  return {
    element,
    destroy() {
      element.remove();
    },
  };
}
