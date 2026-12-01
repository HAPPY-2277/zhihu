/**
 * 全项目唯一出现 CSS 选择器字面量的文件（AGENTS.md §5、plan.md §5 T1-5）。
 * 业务代码 MUST 从这里取值；别处出现裸选择器即视为缺陷。
 *
 * 本文件只放「常量 + 判定纯函数」，不做 DOM 查询，保证可离线单测（1-2 的判定入口）。
 */
import type { IneligibleReason } from '../shared/types';

/** 正文容器候选链，按顺序降级；全部落空才降级 document.body（AGENTS.md §7 E05） */
export const CONTENT_CONTAINER_SELECTORS: readonly string[] = [
  'article',
  '.RichText',
  '[class*="RichText"]',
];

/**
 * 正文块级节点。只取 `p` 会漏掉列表、小标题与代码块：实测一篇专栏文章 9234 字里有 7492 字在 `li`，
 * 只数 `p` 会少 80%，1-3 的字数偏差直接爆掉。
 * 组合选择器一次取回，保证文档顺序（段落 idx 顺序依赖它）。
 */
export const PARAGRAPH_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, pre, figcaption';

/** 标题候选链，取首个非空文本；全落空回落到 document.title */
export const TITLE_SELECTORS: readonly string[] = [
  '.QuestionHeader-title',
  '.Post-Title',
  'h1',
];

/**
 * 正文范围根。回答页同屏常有两三个 .RichText（本回答 + 其它回答 + 推荐），
 * 全文档取会把别人的回答算进来：实测一篇 121 字的短回答被算成 43 段 3219 字。
 * 所以先收窄到「当前这条回答 / 这篇文章」，再在范围内找正文。
 */
export const ANSWER_SCOPE_SELECTOR = '.AnswerItem, .ContentItem.AnswerItem';
export const ARTICLE_SCOPE_SELECTOR = '.Post-RichTextContainer, .Post-RichText';

/**
 * 降级到 body 时需要排除的外壳容器。
 * 不排除的话，导航/相关推荐/页脚的段落会被当成正文，字数虚高（1-3 的偏差判定就失真了）。
 */
export const NOISE_CONTAINER_SELECTORS: readonly string[] = ['header', 'nav', 'footer', 'aside'];

/**
 * 分区名候选链（T4-1）。专栏页在标题下方，回答页在问题头里；都取话题链接的可见文本。
 * 一枚都取不到时由调用方回落到「未分区」，不编造分区（4-1 的分区归类判定要的是真实值）。
 */
export const SECTION_SELECTORS: readonly string[] = [
  '.Post-Topic a',
  '.QuestionTopic .TopicLink',
  '.QuestionHeader-topics .TopicLink',
  'a[href*="/topic/"]',
];

/** 注入 URL 白名单（plan.md §0.6.3，逐字对应，不得自行放宽） */
const ANSWER_URL_PATTERN = /^https:\/\/www\.zhihu\.com\/question\/\d+\/answer\/\d+(?:[/?#]|$)/;
const ARTICLE_URL_PATTERN = /^https:\/\/zhuanlan\.zhihu\.com\/p\/\d+(?:[/?#]|$)/;

/** 正文下限：有效段落 ≥3 且总字数 ≥800（plan.md §0.6.3） */
export const MIN_PARAGRAPHS = 3;
export const MIN_TOTAL_CHARS = 800;

/**
 * 是否在注入白名单内。纯函数，不读 DOM，可离线断言（验收 1-2）。
 * 白名单外的页面一律 false：无日志、无 DOM 副作用。
 */
export function shouldInject(url: string): boolean {
  if (typeof url !== 'string' || url.length === 0) return false;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;

  // 只比对 origin + pathname：query/hash 不参与判定，也避免把 userinfo、端口带进来
  const normalized = `${parsed.origin}${parsed.pathname}`;
  return ANSWER_URL_PATTERN.test(normalized) || ARTICLE_URL_PATTERN.test(normalized);
}

/** 正文下限判定结果，直接映射到 ReaderSnapshot 的 eligible/reason */
export interface EligibilityVerdict {
  eligible: boolean;
  reason?: IneligibleReason;
}

/**
 * 正文下限判定（验收 1-9）。
 * 段落数为 0 说明候选链与 body 降级都没拿到东西，记 'no-content'；拿到了但不够，记 'short'。
 */
export function judgeEligibility(paragraphs: readonly { chars: number }[]): EligibilityVerdict {
  if (paragraphs.length === 0) return { eligible: false, reason: 'no-content' };

  const totalChars = paragraphs.reduce((sum, p) => sum + p.chars, 0);
  if (paragraphs.length < MIN_PARAGRAPHS || totalChars < MIN_TOTAL_CHARS) {
    return { eligible: false, reason: 'short' };
  }
  return { eligible: true };
}
