/**
 * 确定性门禁层（plan §2.3 第 4 步 / T3-4，E07）。
 *
 * 硬约束：本文件 MUST NOT 出现 LLM 调用、DOM 访问、随机数、时间依赖。
 * 只做四件事——锚定逐字定位、剧透实体检测、3-gram 去重、长度与语气约束。
 * 为什么单独一层：prompt 约束是「希望」，这一层是「保证」，答辩时被追问的就是它。
 */
import type { Hook, Paragraph } from './types';

export const HOOK_MIN_CHARS = 6;
export const HOOK_MAX_CHARS = 42;
export const TITLE_MIN_CHARS = 2;
export const TITLE_MAX_CHARS = 18;
/** 两条候选 3-gram 相似度超过该值就丢后出现的（E07） */
export const JACCARD_LIMIT = 0.6;

/** 营销词与硬性禁用句式（plan §2.3 persona_voice 准则 2、3） */
const BANNED_PHRASES = ['震惊', '必看', '错过后悔', '速看', '千万别', '您真有', '聪明的您', '绝对想不到'];

/** 归一化只做「同一段文字换排版仍能对齐」的最小处理，MUST NOT 做同义词替换式模糊匹配 */
export function normalizeForMatch(text: string): string {
  return text
    .replace(/[\s\u3000]+/g, '')
    .replace(/[“”„‟"']/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[，。、；：！？,.;:!?]/g, '');
}

function chars(text: string): string[] {
  return Array.from(text);
}

/** 锚定：quote 必须逐字出现在指定段落的正文里（plan §2.3 门禁第 1 条） */
export function isAnchored(anchor: Hook['anchor'], paragraphs: readonly Paragraph[]): boolean {
  const paragraph = paragraphs[anchor.paragraphIdx];
  if (!paragraph) return false;
  const quote = normalizeForMatch(anchor.quote);
  if (quote.length < 2) return false;
  return normalizeForMatch(paragraph.text).includes(quote);
}

/**
 * 从后文窗口里抽出「说出来就等于剧透」的实体：数字/百分比、书名号内容、引号内短语、长英文专名。
 * 判定准则取「可逐字定位」而非语义理解——语义判断交给下游人工盲评（3-5），这里只挡住最硬的泄露。
 */
export function extractRevealTokens(windowText: string): string[] {
  const tokens = new Set<string>();

  for (const match of windowText.matchAll(/\d+(?:\.\d+)?\s*(?:%|万|亿|年|岁|倍|人|天|小时)/g)) {
    tokens.add(match[0].replace(/\s+/g, ''));
  }
  for (const match of windowText.matchAll(/《([^》]{2,20})》/g)) {
    if (match[1]) tokens.add(match[1].trim());
  }
  for (const match of windowText.matchAll(/[“"]([^”"]{2,16})[”"]/g)) {
    if (match[1]) tokens.add(match[1].trim());
  }
  for (const match of windowText.matchAll(/[A-Za-z][A-Za-z0-9.+-]{3,}/g)) {
    tokens.add(match[0]);
  }

  // 单个实体不足以说明问题：太短的 token 在任何句子里都会误命中
  return [...tokens].filter((token) => normalizeForMatch(token).length >= 2);
}

/** 钩子里出现窗口实体 → 视为剧透（只说「有个数跟你现在想的反着来」，不说那个数是多少） */
export function leaksRevealToken(text: string, tokens: readonly string[]): boolean {
  const flat = normalizeForMatch(text);
  return tokens.some((token) => {
    const normalized = normalizeForMatch(token);
    return normalized.length >= 2 && flat.includes(normalized);
  });
}

/** 去标点后的字符 3-gram；不足 3 字时整串作为一个 gram，避免空集让去重失效 */
export function trigrams(text: string): string[] {
  const list = chars(normalizeForMatch(text));
  if (list.length === 0) return [];
  if (list.length <= 3) return [list.join('')];
  const grams: string[] = [];
  for (let i = 0; i + 3 <= list.length; i += 1) grams.push(list.slice(i, i + 3).join(''));
  return grams;
}

export function jaccard(a: readonly string[], b: readonly string[]): number {
  const left = new Set(a);
  const right = new Set(b);
  if (left.size === 0 && right.size === 0) return 0;
  let shared = 0;
  for (const gram of left) if (right.has(gram)) shared += 1;
  return shared / (left.size + right.size - shared);
}

/** 语气违规检测，返回第一个命中的词/句式；null 表示通过（plan §2.3 准则 2～5） */
export function findVoiceViolation(text: string): string | null {
  for (const word of BANNED_PHRASES) {
    if (text.includes(word)) return word;
  }
  if (/[!！]{2,}/.test(text)) return '连续感叹号';
  if (/(\.{3,}|。{3,}|…{2,})/.test(text)) return '堆叠省略号';
  if (/https?:\/\//.test(text)) return '外链';
  return null;
}

/** 长度约束：超长不截断，直接判不合格——钩子截一半就是语义事故，交给降级链重出 */
export function isLengthOk(text: string, max = HOOK_MAX_CHARS, min = HOOK_MIN_CHARS): boolean {
  const length = Array.from(text.trim()).length;
  return length >= min && length <= max;
}

export type RejectReason = 'anchor' | 'spoiler' | 'duplicate' | 'length' | 'voice' | 'strategy';

export interface GateWindow {
  /** 未读窗口的后文段落，用于抽剧透实体（不参与锚定） */
  windowText: string;
}

export interface GateResult {
  accepted: Hook[];
  rejected: Array<{ hook: Hook; reason: RejectReason }>;
}

/**
 * 逐条过门禁。策略互斥：同一 strategy 只保留第一条，保证「三条各一份」的契约（contracts §2.1）。
 * 顺序有意为之：先锚定（最便宜的硬伤）→ 长度 → 语气 → 剧透 → 去重（最贵）。
 */
export function gateHooks(hooks: readonly Hook[], paragraphs: readonly Paragraph[], window: GateWindow): GateResult {
  const accepted: Hook[] = [];
  const rejected: Array<{ hook: Hook; reason: RejectReason }> = [];
  const revealTokens = extractRevealTokens(window.windowText);
  const seenStrategies = new Set<string>();

  for (const hook of hooks) {
    if (seenStrategies.has(hook.strategy)) {
      rejected.push({ hook, reason: 'strategy' });
      continue;
    }
    if (!isAnchored(hook.anchor, paragraphs)) {
      rejected.push({ hook, reason: 'anchor' });
      continue;
    }
    if (!isLengthOk(hook.text) || (hook.title !== undefined && !isLengthOk(hook.title, TITLE_MAX_CHARS, TITLE_MIN_CHARS))) {
      rejected.push({ hook, reason: 'length' });
      continue;
    }
    if (findVoiceViolation(hook.text)) {
      rejected.push({ hook, reason: 'voice' });
      continue;
    }
    if (leaksRevealToken(hook.text, revealTokens)) {
      rejected.push({ hook, reason: 'spoiler' });
      continue;
    }
    const grams = trigrams(hook.text);
    const duplicated = accepted.some((kept) => jaccard(grams, trigrams(kept.text)) > JACCARD_LIMIT);
    if (duplicated) {
      rejected.push({ hook, reason: 'duplicate' });
      continue;
    }
    accepted.push(hook);
    seenStrategies.add(hook.strategy);
  }

  return { accepted, rejected };
}
