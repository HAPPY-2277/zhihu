/**
 * 离开守护的引子句（用户 2026-12-03 增量需求）。
 *
 * 读者点开别的窗口时，小窗里要挂一句「接下来很吸引人」的原话。这句 MUST 逐字来自原文，
 * 不改写、不概括——R01 的锚定要求在这一层就成立，答辩时可以直接把句子回溯到段落。
 * 与引子（Hook）的区别：引子说的是「后头有转折」，这里直接递上那句话本身，所以更要避开结论。
 *
 * 纯函数：无 DOM、无时钟、无随机，可离线单测。
 */
import type { Paragraph } from './types';

export const TEASER_MIN_CHARS = 12;
export const TEASER_MAX_CHARS = 56;
/** 往后看 22%：够近才叫「接下来」，也把真正的结论留在原文里 */
export const TEASER_SPAN = 0.22;
/** 至少看 4 段：短文章的段落长，只看两段经常挑不出可用的一句 */
export const TEASER_MIN_PARAGRAPHS = 4;
/** 快读到底就别再拦了：剩下的是收尾，拦下来也换不回注意力 */
export const TEASER_MAX_PROGRESS = 0.95;

/** 结论句不做引子：递出去等于把答案说了（R01） */
const CONCLUSION_WORDS = ['所以', '因此', '总之', '综上', '可见', '结论', '说到底'];
/** 张力词：命中越多越像「不得不往下看」的那句 */
const TENSION_WORDS = [
  '但是',
  '结果',
  '后来',
  '没想到',
  '突然',
  '直到',
  '原来',
  '偏偏',
  '然而',
  '反而',
  '差点',
  '竟然',
];

export interface Teaser {
  /** 逐字原文，含句末标点 */
  text: string;
  paragraphIdx: number;
}

/** 按句末标点切句；顺带处理段落里的换行（知乎正文常见「一句话一行」） */
export function splitSentences(text: string): string[] {
  const parts = text
    .split(/(?<=[。！？!?；;])/u)
    .flatMap((part) => part.split(/\n+/))
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return pullClosers(parts);
}

/** 右引号/右括号落在句号之后，会被切成下一句的开头：挪回上一句，否则引子从「」」起头 */
function pullClosers(parts: readonly string[]): string[] {
  const out: string[] = [];
  for (const part of parts) {
    const matched = /^[」』”’"'）】\]]+/u.exec(part);
    if (matched && out.length > 0) {
      out[out.length - 1] = `${out[out.length - 1]}${matched[0]}`;
      const rest = part.slice(matched[0].length).trim();
      if (rest) out.push(rest);
      continue;
    }
    out.push(part);
  }
  return out;
}

function sentenceChars(sentence: string): number {
  return Array.from(sentence).length;
}

/** 单句是否够格当引子：长度、语言、以及「单独拿出来读也通」 */
function isUsable(sentence: string): boolean {
  const length = sentenceChars(sentence);
  if (length < TEASER_MIN_CHARS || length > TEASER_MAX_CHARS) return false;
  // 冒号结尾的句子是在引列表，单看只有半个意思
  if (/[：:]$/.test(sentence)) return false;
  if (CONCLUSION_WORDS.some((word) => sentence.includes(word))) return false;
  // 纯英文/数字/符号不当引子：中文读者看不出张力，也没有「接下来」的语气
  if (!/[\u4e00-\u9fa5]/.test(sentence)) return false;
  return true;
}

/**
 * 给候选句打分。距离惩罚是有意的：读者刚离开的位置后面那句最像「接着说」，
 * 隔了两段的悬念句虽然更抓人，但读者回来会先找不到自己在哪。
 */
export function scoreTeaser(sentence: string, paragraphOffset: number): number {
  let score = 1;
  if (/[？?]/.test(sentence)) score += 2;
  for (const word of TENSION_WORDS) {
    if (sentence.includes(word)) score += 1.2;
  }
  if (/[「“"]/.test(sentence)) score += 1;
  if (/\d/.test(sentence)) score += 0.6;
  score -= paragraphOffset * 0.8;
  return Math.round(score * 100) / 100;
}

/**
 * 从「当前位置之后的近段」里挑一句。
 * 返回 null 表示宁可不弹也不编：没有可引的原话时由调用方放弃这次守护。
 */
export function pickTeaser(paragraphs: readonly Paragraph[], progress: number): Teaser | null {
  const total = paragraphs.length;
  if (total < 3) return null;

  const clamped = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  if (clamped > TEASER_MAX_PROGRESS) return null;

  const start = Math.min(total - 1, Math.floor(clamped * total));
  // 末两段多半是收束与结论，整段不取（R01）
  const stop = Math.min(total - 2, start + Math.max(TEASER_MIN_PARAGRAPHS, Math.ceil(total * TEASER_SPAN)));

  let best: { teaser: Teaser; score: number } | null = null;
  for (let idx = start; idx < stop; idx += 1) {
    const paragraph = paragraphs[idx];
    if (!paragraph) continue;
    for (const sentence of splitSentences(paragraph.text)) {
      if (!isUsable(sentence)) continue;
      const score = scoreTeaser(sentence, idx - start);
      // 同分留先出现的：越靠前越像「紧接着的那句」
      if (best === null || score > best.score) {
        best = { teaser: { text: sentence, paragraphIdx: idx }, score };
      }
    }
  }
  return best?.teaser ?? null;
}
