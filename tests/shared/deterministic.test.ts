import { describe, expect, it } from 'vitest';
import {
  extractRevealTokens,
  findVoiceViolation,
  gateHooks,
  isAnchored,
  isLengthOk,
  jaccard,
  leaksRevealToken,
  trigrams,
} from '../../src/shared/deterministic';
import type { Hook, Paragraph } from '../../src/shared/types';

const paragraphs: Paragraph[] = [
  { idx: 0, text: '开头这段讲的是现象，还没给结论。', chars: 18, top: 0 },
  { idx: 1, text: '接下来作者会推翻前面的说法，说真正的原因是供给端。', chars: 26, top: 100 },
  { idx: 2, text: '最后他给出一个数字，成本下降了 47%，还说《规模效应》这本书被误读了。', chars: 36, top: 200 },
];

const windowText = paragraphs.map((p) => p.text).join('');

function hook(overrides: Partial<Hook> = {}): Hook {
  return {
    schemaVersion: '0.1',
    contentId: '0123456789abcdef',
    progressBucket: 3,
    strategy: 'suspense',
    text: '哎，你这时候走，后面那段把前面的结论推翻了。',
    anchor: { paragraphIdx: 1, quote: '真正的原因是供给端' },
    source: 'llm',
    createdAt: 1,
    ...overrides,
  };
}

describe('锚定', () => {
  it('quote 逐字出现在指定段落里 → 通过', () => {
    expect(isAnchored({ paragraphIdx: 1, quote: '真正的原因是供给端' }, paragraphs)).toBe(true);
  });

  it('quote 在别的段落（跨段拼接）→ 不算锚定', () => {
    expect(isAnchored({ paragraphIdx: 0, quote: '真正的原因是供给端' }, paragraphs)).toBe(false);
  });

  it('空白与标点差异不影响对齐', () => {
    expect(isAnchored({ paragraphIdx: 1, quote: '真正的原因 是供给端' }, paragraphs)).toBe(true);
  });

  it('段落越界 → 不锚定，不抛错', () => {
    expect(isAnchored({ paragraphIdx: 99, quote: '供给端' }, paragraphs)).toBe(false);
  });
});

describe('剧透实体', () => {
  it('抽出百分比、书名号、英文专名', () => {
    const tokens = extractRevealTokens(windowText);
    expect(tokens).toContain('47%');
    expect(tokens).toContain('规模效应');
    expect(tokens.some((t) => t.length >= 4)).toBe(true);
  });

  it('钩子里说出那个数字 → 判剧透', () => {
    const tokens = extractRevealTokens(windowText);
    expect(leaksRevealToken('后面有个数，成本下降了 47%，跟你现在想的反着。', tokens)).toBe(true);
  });

  it('只说「有个数」不说具体值 → 通过', () => {
    const tokens = extractRevealTokens(windowText);
    expect(leaksRevealToken('后面有个数，跟你现在想的正好反着来。', tokens)).toBe(false);
  });
});

describe('去重', () => {
  it('3-gram 相似度：同句为 1，无关为 0', () => {
    const a = trigrams('后面那段把结论推翻了');
    expect(jaccard(a, trigrams('后面那段把结论推翻了'))).toBe(1);
    expect(jaccard(a, trigrams('另有其人'))).toBe(0);
  });

  it('不足 3 字时整串作为一个 gram，不返回空集', () => {
    expect(trigrams('嘿')).toEqual(['嘿']);
  });

  it('近似表达相似度超过 0.6', () => {
    const a = trigrams('后面那段把前面的结论给推翻了');
    const b = trigrams('后面那段把前面的结论推翻了');
    expect(jaccard(a, b)).toBeGreaterThan(0.6);
  });
});

describe('语气与长度', () => {
  it('营销词被判违规', () => {
    expect(findVoiceViolation('震惊，后面还有更猛的')).toBe('震惊');
  });

  it('连续感叹号、堆叠省略号、外链被判违规', () => {
    expect(findVoiceViolation('真的！！')).toBe('连续感叹号');
    expect(findVoiceViolation('这个嘛……你自己看')).toBe('堆叠省略号');
    expect(findVoiceViolation('详见 https://example.com')).toBe('外链');
  });

  it('正常句子通过', () => {
    expect(findVoiceViolation('哎，你这会儿走，后面那段把前面的结论给推翻了。')).toBeNull();
  });

  it('长度边界：5/6/42/43', () => {
    expect(isLengthOk('刚好五个字')).toBe(false);
    expect(isLengthOk('刚好六个字啊')).toBe(true);
    expect(isLengthOk('一'.repeat(42))).toBe(true);
    expect(isLengthOk('一'.repeat(43))).toBe(false);
  });
});

describe('gateHooks 全链路', () => {
  const window = { windowText };

  it('三条策略各一条 → 全通过', () => {
    const result = gateHooks(
      [
        hook(),
        hook({ strategy: 'counterintuitive', text: '后面有个数，跟你现在想的正好反着来。' }),
        hook({ strategy: 'unfinished', text: '他最后没回答的那个问题，才是最难的那部分。' }),
      ],
      paragraphs,
      window,
    );
    expect(result.accepted).toHaveLength(3);
    expect(result.rejected).toHaveLength(0);
  });

  it('同一策略重复 → 只留第一条', () => {
    const result = gateHooks([hook(), hook({ text: '另一句完全不同的说法在这里。' })], paragraphs, window);
    expect(result.accepted).toHaveLength(1);
    expect(result.rejected[0]?.reason).toBe('strategy');
  });

  it('锚定失败被拒', () => {
    const result = gateHooks([hook({ anchor: { paragraphIdx: 1, quote: '这句话原文里没有' } })], paragraphs, window);
    expect(result.rejected[0]?.reason).toBe('anchor');
  });

  it('剧透被拒', () => {
    const result = gateHooks([hook({ text: '后面会告诉你成本降了 47%，挺意外。' })], paragraphs, window);
    expect(result.rejected[0]?.reason).toBe('spoiler');
  });

  it('语气违规被拒', () => {
    const result = gateHooks([hook({ text: '千万别走，后面还有必看的一段。' })], paragraphs, window);
    expect(result.rejected[0]?.reason).toBe('voice');
  });

  it('超长被拒（不截断）', () => {
    const result = gateHooks([hook({ text: '一'.repeat(43) })], paragraphs, window);
    expect(result.rejected[0]?.reason).toBe('length');
  });

  it('两条措辞近似 → 后出现的判重复', () => {
    const result = gateHooks(
      [
        hook({ text: '后面那段把前面的结论给推翻了。' }),
        hook({ strategy: 'unfinished', text: '后面那段把前面的结论推翻了。' }),
      ],
      paragraphs,
      window,
    );
    expect(result.accepted).toHaveLength(1);
    expect(result.rejected[0]?.reason).toBe('duplicate');
  });
});
