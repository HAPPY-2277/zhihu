import { describe, expect, it } from 'vitest';
import { pickTeaser, scoreTeaser, splitSentences, TEASER_MAX_CHARS } from '../../src/shared/teaser';
import type { Paragraph } from '../../src/shared/types';

/** 造段落：top 与 chars 只是占位，选句逻辑不读它们 */
function paras(texts: readonly string[]): Paragraph[] {
  return texts.map((text, idx) => ({ idx, text, chars: text.length, top: idx * 100 }));
}

const article = paras([
  '开头先说一个我自己的经历，那年我二十三岁，刚从学校出来。',
  '我在一家小公司做运营，每天的工作就是改标题、发推送、看数据。',
  '结果那年冬天公司突然裁掉了一半人，我被留下了，却不知道自己还能做什么。',
  '后来我才知道，留下我的原因跟我以为的完全不是一回事。',
  '老板说，他看中的不是我的能力，而是我每天下班后还愿意留下来改文案。',
  '所以这件事教给我的道理很简单：先把手里的事做扎实。',
  '最后我想说，运气也是实力的一部分吧。',
]);

describe('切句', () => {
  it('按句末标点切开，保留标点', () => {
    expect(splitSentences('他说：「你走吧。」我没动。')).toEqual(['他说：「你走吧。」', '我没动。']);
  });

  it('段落内的换行也当断句', () => {
    expect(splitSentences('第一行\n第二行')).toEqual(['第一行', '第二行']);
  });

  it('空串与纯空白不产出句子', () => {
    expect(splitSentences('   \n  ')).toEqual([]);
  });
});

describe('候选句打分', () => {
  it('问句 > 平铺直叙的陈述句', () => {
    const question = scoreTeaser('那你说，他到底图什么？', 0);
    const statement = scoreTeaser('他那天下午一直在办公室里坐着。', 0);
    expect(question).toBeGreaterThan(statement);
  });

  it('张力词与引号都加分', () => {
    const plain = scoreTeaser('他那天下午一直在办公室里坐着。', 0);
    const tense = scoreTeaser('结果他忽然说了一句「我不干了」，我愣住了。', 0);
    expect(tense).toBeGreaterThan(plain);
  });

  it('距离越远扣分越多', () => {
    const near = scoreTeaser('结果他忽然说了一句「我不干了」。', 0);
    const far = scoreTeaser('结果他忽然说了一句「我不干了」。', 3);
    expect(far).toBeLessThan(near);
  });
});

describe('挑引子句', () => {
  it('只从当前位置之后的段落里挑', () => {
    const picked = pickTeaser(article, 0.3);
    expect(picked).not.toBeNull();
    expect(picked!.paragraphIdx).toBeGreaterThanOrEqual(Math.floor(0.3 * article.length));
  });

  it('不取末两段：那里是收束与结论', () => {
    const picked = pickTeaser(article, 0.6);
    expect(picked).not.toBeNull();
    expect(picked!.paragraphIdx).toBeLessThan(article.length - 2);
  });

  it('排除带「所以 / 因此 / 结论」的结论句', () => {
    const conclusionOnly = paras([
      '所以这件事教给我的道理其实很简单，大家都懂。',
      '因此我一直觉得，运气也是实力的一部分吧。',
      '总之，这就是我要说的全部内容了，没什么新鲜的。',
      '结论就摆在前头，没什么可再补充的了。',
    ]);
    expect(pickTeaser(conclusionOnly, 0)).toBeNull();
  });

  it('句长超出上限的不选', () => {
    const long = '这是一句特别特别长的句子，'.repeat(6);
    const picked = pickTeaser(paras([long, long, long, long]), 0);
    expect(picked).toBeNull();
  });

  it('挑出来的每句都不超过天花板，且逐字来自原段落', () => {
    const picked = pickTeaser(article, 0.1);
    expect(picked).not.toBeNull();
    const source = article[picked!.paragraphIdx]!.text;
    expect(source).toContain(picked!.text);
    expect(Array.from(picked!.text).length).toBeLessThanOrEqual(TEASER_MAX_CHARS);
  });

  it('同一输入同一结果（无随机）', () => {
    expect(pickTeaser(article, 0.25)).toEqual(pickTeaser(article, 0.25));
  });

  it('段落太少或已读到结尾时宁可不弹', () => {
    expect(pickTeaser(paras(['只有一段不够长的文字。', '第二段也不够。']), 0.3)).toBeNull();
    expect(pickTeaser(article, 0.97)).toBeNull();
  });

  it('进度越界（NaN / 负数）按开头处理，不抛错', () => {
    expect(() => pickTeaser(article, Number.NaN)).not.toThrow();
    expect(pickTeaser(article, -1)?.paragraphIdx ?? 0).toBeGreaterThanOrEqual(0);
  });
});
