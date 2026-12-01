import { isEmptyAggregate, type DayAggregate, type RhythmBand } from '../shared/footprint';import { formatDwell, formatPercent, truncateChars } from './format';

/**
 * AI 结论层（T4-5）。
 *
 * 当前实现是**本地规则引擎**：结论全部由聚合数字直接算出，离线可复现、无密钥也能跑。
 * 为什么不是先接模型：4-5 要求断网可用（L0），而模型可能不可用；规则层先保证「没有编造」，
 * 代理通后只需在同一接口后替换 `source`，UI 与测试不用改。
 *
 * 红线（R05）：所有数字都来自 aggregate，不写「提升 X%」「更专注」这类无据结论。
 */

export interface Interpretation {
  /** 一句阅读画像，≤40 字 */
  portrait: string;
  /** 三条洞察；空数据时为空数组，由 UI 显示引导而不是编造 */
  insights: string[];
  source: 'local-rules' | 'empty';
}

export const PORTRAIT_MAX_CHARS = 40;

export const RHYTHM_LABEL: Record<RhythmBand, string> = {
  immersive: '沉浸',
  steady: '匀速',
  skimming: '速览',
};

/** 画像模板固定，只换数字与分区名；超出 40 字时按码点截断，不让气泡/标题撑破布局 */
function portraitOf(text: string): string {
  return truncateChars(text, PORTRAIT_MAX_CHARS);
}

/**
 * 生成画像与洞察。顺序固定：主星系 → 完成度 → 最久一篇，保证每次刷新文案一致，
 * 也方便人工核对数字（4-1 的分区判定就看第一条）。
 */
export function interpretDay(aggregate: DayAggregate): Interpretation {
  if (isEmptyAggregate(aggregate)) {
    return {
      portrait: '今天还没有足迹。读一篇长文，这里就亮起第一颗星。',
      insights: [],
      source: 'empty',
    };
  }

  const top = aggregate.topSections[0];
  const section = top ? truncateChars(top.section, 6) : '未分区';
  const minutes = Math.max(1, Math.round(aggregate.totalDwellMs / 60_000));

  const portrait = portraitOf(
    `今天在『${section}』星系待了 ${minutes} 分钟，点亮 ${aggregate.sessionCount} 颗星球`,
  );

  const insights: string[] = [];

  if (top) {
    const share = aggregate.totalDwellMs === 0 ? 0 : top.dwellMs / aggregate.totalDwellMs;
    insights.push(
      `『${truncateChars(top.section, 8)}』占今日停留 ${formatPercent(share)}，是主星系`,
    );
  }

  const { finished, abandoned } = aggregate.completion;
  if (abandoned > 0) {
    insights.push(`有 ${abandoned} 颗星球亮度不到 20%，多半只是路过`);
  } else if (finished > 0) {
    insights.push(`${finished} 颗星球读到了九成以上，今天收得挺整`);
  }

  const longest = aggregate.longest;
  if (longest) {
    const name = longest.title.trim() ? `《${truncateChars(longest.title, 12)}》` : '停留最久的那一篇';
    insights.push(
      `${name}停留最久：${formatDwell(longest.dwellMs)}，读了 ${formatPercent(longest.progress)}`,
    );
  }

  return { portrait, insights: insights.slice(0, 3), source: 'local-rules' };
}
