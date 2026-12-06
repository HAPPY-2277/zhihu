/**
 * 「这次点击算不算离开文章」的纯判定（2026-12-03 增量需求第二版）。
 *
 * 需求变了：不是等读者走了再提醒，而是把跳转按住在文章页，确认后再放行。
 * 所以这一层的职责是——从一次点击里认出「真正会离开当前文档的那个地址」：
 * 同页锚点、只换 hash、下载链接、javascript:/mailto: 都不算；外链与跨页算。
 *
 * 纯函数：不读 DOM、不看时间，DOM 侧只负责把 a[href] 的属性喂进来（content/leave-intent.ts）。
 */
export const LEAVE_URL_MAX_CHARS = 2048;

export interface LeaveTarget {
  /** 绝对地址，确认离开后由小窗负责跳过去 */
  url: string;
  /** 原链接带 target=_blank：确认离开时开新标签页，而不是改掉当前标签页 */
  newTab: boolean;
}

export interface LeaveTargetInput {
  /** a[href] 的原值，可为相对路径 */
  href: string | null | undefined;
  /** a[target] */
  target?: string | null;
  /** a[download]：下载不是「去看下一页」，不拦 */
  download?: string | null;
  /** 当前文档地址，用于解析相对路径并识别同页跳转 */
  currentHref: string;
}

export function parseLeaveTarget(input: LeaveTargetInput): LeaveTarget | null {
  if (!input.href) return null;
  // 空字符串也算有 download 属性（<a download> 取出来就是 ''）
  if (input.download !== null && input.download !== undefined) return null;

  let url: URL;
  try {
    url = new URL(input.href, input.currentHref);
  } catch {
    // 当前地址读不出来时，只接受本身就是绝对地址的链接
    try {
      url = new URL(input.href);
    } catch {
      return null;
    }
  }

  // 只拦真正的网页跳转：javascript: / mailto: / tel: / chrome: 一律放行
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.href.length > LEAVE_URL_MAX_CHARS) return null;

  const newTab = input.target === '_blank' || input.target === '_new';

  let current: URL;
  try {
    current = new URL(input.currentHref);
  } catch {
    return { url: url.href, newTab };
  }

  // 同页内跳（目录、评论锚点、只改 hash）：读者没打算走，不拦
  const sameDocument =
    url.origin === current.origin &&
    url.pathname === current.pathname &&
    url.search === current.search &&
    url.hash !== current.hash;
  if (sameDocument && !newTab) return null;

  // 指向自己（刷新/回到本页）：拦下来没有意义
  if (!newTab && url.href === current.href) return null;

  return { url: url.href, newTab };
}
