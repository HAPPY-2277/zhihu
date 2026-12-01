/**
 * 出站字段白名单（plan §0.7 / T3-8 / 验收 3-11）。
 *
 * 为什么是「过滤器」而不是「调用方自觉」：请求体在某处被拼装，只要有一处多用了一个字段，
 * 隐私承诺就破了。唯一出口在这里，构造请求体 MUST 只能拿到本函数返回的对象。
 */
import type { OutboundPayload } from './types';

/** §0.7 允许出站的四个字段，顺序即白名单顺序；新增字段 MUST 先改 §0.7 与计划书 */
export const OUTBOUND_KEYS = ['contentId', 'title', 'sessionId', 'paragraphs'] as const;

/** 未读窗口最多带 40 段：窗口本身就是 [p, p+0.35]，再多说明切片逻辑写错了 */
export const MAX_PARAGRAPHS = 40;
/** 单段上限：超长段落多半是降级到 body 拿到的噪声，截断比整篇外发安全 */
export const MAX_PARAGRAPH_CHARS = 1200;
export const MAX_TITLE_CHARS = 120;

const CONTENT_ID_RE = /^[0-9a-f]{16}$/;
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 把任意输入压成四字段载荷。入参不合法返回 null——调用方 MUST 走降级，
 * MUST NOT 拆字段补发（补出来的请求体就是绕过白名单）。
 */
export function pickOutbound(input: unknown): OutboundPayload | null {
  if (typeof input !== 'object' || input === null) return null;
  const source = input as Record<string, unknown>;

  const contentId = typeof source.contentId === 'string' ? source.contentId.trim() : '';
  if (!CONTENT_ID_RE.test(contentId)) return null;

  const sessionId = typeof source.sessionId === 'string' ? source.sessionId.trim() : '';
  if (!SESSION_ID_RE.test(sessionId)) return null;

  const title = typeof source.title === 'string' ? source.title.trim().slice(0, MAX_TITLE_CHARS) : '';

  const rawParagraphs = Array.isArray(source.paragraphs) ? source.paragraphs : [];
  const paragraphs = rawParagraphs
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .slice(0, MAX_PARAGRAPHS)
    .map((item) => (item.length > MAX_PARAGRAPH_CHARS ? item.slice(0, MAX_PARAGRAPH_CHARS) : item));
  if (paragraphs.length === 0) return null;

  // 逐字段显式重建：对象展开会把原对象的额外键带出去
  return { contentId, title, sessionId, paragraphs };
}

/** 自检用：确认一个即将发送的对象只有白名单四个键（3-11 的断言口径） */
export function outboundKeysOf(payload: unknown): string[] {
  if (typeof payload !== 'object' || payload === null) return [];
  return Object.keys(payload as Record<string, unknown>).sort();
}
