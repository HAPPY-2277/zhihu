/**
 * 引子生成的三步模型接口（第 2/3/5 步）与两种实现：本地 mock、代理。
 *
 * 为什么把 provider 抽出来：七步流水线里只有这三步需要「模型」，其余四步（切片、门禁、缓存、降级）
 * 都是本地的确定性代码。抽出来之后，mock 能在无密钥、无网络的环境里跑通全链路（今日通道决策），
 * 换真实模型只替换 provider，不动流水线；验收用的回放与单测也不会因为模型漂移而失效。
 *
 * 出站纪律（plan §0.7）：代理实现只允许把 `pickOutbound` 的四字段载荷送出去，
 * 张力点、段落下标、进度这些内部中间量 MUST NOT 进请求体。
 */
import type { Hook, HookSource, HookStrategy, OutboundPayload } from '../shared/types';
import { pickOutbound } from '../shared/outbound';
import { HOOK_SCHEMA_VERSION } from '../shared/schema';
import { MSG_HOOK_REQUEST, type HookRequestAction, type HookRequestResponse } from '../shared/messages';

/** 第 2 步的输出。五类张力点对应 plan §2.3：反转点 / 关键结论 / 反直觉观点 / 数据案例 / 争议点 */
export interface TensionPoints {
  turns: string[];
  conclusions: string[];
  counterintuitive: string[];
  evidence: string[];
  controversies: string[];
}

export interface HookProviderInput {
  contentId: string;
  /** floor(progress * 10)，0..10 */
  bucket: number;
  /** 0..1，用于模板里说「还剩几成」 */
  progress: number;
  title: string;
  /** 未读窗口 [p, p+0.35] 的段落纯文本 */
  window: string[];
  /** 窗口第一段在全文中的下标（构造 anchor 用） */
  windowStart: number;
}

export interface HookRewrite {
  text: string;
  title?: string;
}

export interface HookProvider {
  /** 钉版本的模型 id，写进 Hook.model（E08） */
  readonly model: string;
  /** prompt 版本号，写进 Hook.promptVersion（E08） */
  readonly promptVersion: string;
  /** 本条链路的来源标记。mock 走 template，真实模型走 llm，UI 据此标注（R06） */
  readonly source: HookSource;
  /**
   * 单次生成：张力点与草稿由一次调用返回，流水线据此跳过独立的 tension / rewrite 两步。
   * 知乎直答单次 2–3s，三次串行塞不进 2.5s 预算，故走这条路径。
   */
  readonly singleShot?: boolean;
  extractTension(input: HookProviderInput): Promise<TensionPoints>;
  /** 返回未校验的原始对象数组，交给 pipeline 过 Schema（T3-5） */
  generateHooks(input: HookProviderInput & { tension: TensionPoints }): Promise<unknown[]>;
  rewrite(hooks: readonly Hook[], input: HookProviderInput): Promise<HookRewrite[]>;
}

// ---------------------------------------------------------------------------
// 本地 mock：确定性的「假模型」，用于无密钥阶段跑通全链路
// ---------------------------------------------------------------------------

/** 模板变体，按 (bucket + 策略序号) 选一条：同一篇文章不同进度必须产出不同文案（T3-3 完成信号） */
const STRATEGY_TEMPLATES: Record<HookStrategy, ReadonlyArray<(rest: string) => string>> = {
  // 每个变体都带「还剩几成」：mock 没有真正的全文理解，靠这个让同一篇文章在不同进度下
  // 必然产出不同文案（T3-3 完成信号要求三点三条内容不同），也顺带验证位置感知这一环
  suspense: [
    (rest) => `还剩${rest}没看，后头那段把前头的话拧了个弯。`,
    (rest) => `还剩${rest}，后头有个转折，你先别急着走。`,
    (rest) => `${rest}没看完呢，后面那段自己跟自己打架。`,
  ],
  counterintuitive: [
    (rest) => `还剩${rest}，后面那个说法跟常识反着来。`,
    (rest) => `${rest}之后有个结论挺反直觉，别急着下判断。`,
    (rest) => `还剩${rest}，里头有个说法跟直觉拧着。`,
  ],
  unfinished: [
    (rest) => `还剩${rest}，作者留了个话头一直没接。`,
    (rest) => `${rest}没看，有个问题作者抛出来就没答。`,
    (rest) => `还剩${rest}，下面几段有个问题一直悬着。`,
  ],
};

const STRATEGY_ORDER: readonly HookStrategy[] = ['suspense', 'counterintuitive', 'unfinished'];

/** 剩余份数说成「七成」「四成」，比「70%」口语，也不会撞剧透实体里的数字 */
export function restInTenths(progress: number): string {
  const remaining = Math.max(0, Math.min(1, 1 - progress));
  const tenths = Math.max(1, Math.round(remaining * 10));
  return ['', '一成', '两成', '三成', '四成', '五成', '六成', '七成', '八成', '九成', '十成'][tenths] ?? '一些';
}

/** 锚定引文：取段落开头 24 字。是原文子串，满足 deterministic.isAnchored 的逐字要求 */
function quoteOf(text: string): string {
  const chars = Array.from(text);
  return chars.slice(0, 24).join('');
}

/** 在窗口里按 首/中/尾 取三个落点，保证三条候选指向后文不同位置 */
function pickWindowIndexes(count: number): number[] {
  if (count <= 0) return [];
  if (count === 1) return [0, 0, 0];
  const mid = Math.floor(count / 2);
  return [0, mid, count - 1];
}

export function createMockProvider(): HookProvider {
  return {
    model: 'mock-local-v1',
    promptVersion: 'mock-p0',
    source: 'template',
    async extractTension(input) {
      const joined = input.window.join('\n');
      const numbers = joined.match(/\d+(?:\.\d+)?\s*(?:%|万|亿|年|岁|倍|人|天|小时)?/g) ?? [];
      const questions = (joined.match(/[？?]/g) ?? []).length;
      // 只做「有没有」的粗判，不试图理解语义——mock 的职责是让流水线跑通，不是产出可用文案
      return {
        turns: input.window.length >= 4 ? ['后文出现立场反转'] : [],
        conclusions: input.window.length >= 2 ? ['后文给出结论'] : [],
        counterintuitive: numbers.length > 0 ? ['后文出现与直觉相反的量级'] : [],
        evidence: numbers.slice(0, 3).map((item) => `后文提到量级 ${item}`),
        controversies: questions > 0 ? ['后文留下未回答的问题'] : [],
      };
    },
    async generateHooks(input) {
      const indexes = pickWindowIndexes(input.window.length);
      return STRATEGY_ORDER.map((strategy, order) => {
        const windowIndex = indexes[order] ?? 0;
        const paragraph = input.window[windowIndex] ?? '';
        if (paragraph.length === 0) return null;
        const variants = STRATEGY_TEMPLATES[strategy];
        const template = variants[(input.bucket + order) % variants.length] ?? variants[0];
        if (!template) return null;
        const text = template(restInTenths(input.progress));
        return {
          schemaVersion: '0.1',
          contentId: input.contentId,
          progressBucket: input.bucket,
          strategy,
          text,
          anchor: { paragraphIdx: input.windowStart + windowIndex, quote: quoteOf(paragraph) },
          source: 'template',
          model: 'mock-local-v1',
          promptVersion: 'mock-p0',
          createdAt: 0,
        };
      }).filter((item) => item !== null);
    },
    async rewrite(hooks) {
      // mock 不做改写：身份函数让「同输入同产出」在回放里成立，也免得把模板文本改坏
      return hooks.map((hook) => (hook.title ? { text: hook.text, title: hook.title } : { text: hook.text }));
    },
  };
}

// ---------------------------------------------------------------------------
// 代理实现：只把四字段载荷发给 background，由 background 转发到自建代理
// ---------------------------------------------------------------------------

function outboundOf(input: HookProviderInput, sessionId: string): OutboundPayload | null {
  return pickOutbound({
    contentId: input.contentId,
    title: input.title,
    sessionId,
    paragraphs: input.window,
  });
}

export interface ProxyProviderOptions {
  endpoint: string;
  sessionId: string;
}

/** 代理响应信封：模型 id 与 prompt 版本由服务端返回，供 Hook 记录（E08） */
interface ProxyEnvelope {
  data: unknown;
  model: string;
  promptVersion: string;
}

const PROXY_MODEL_FALLBACK = 'proxy-pending';
const PROXY_PROMPT_FALLBACK = 'proxy-p0';

/** 代理失败的分类。流水线据此决定降级理由与提示语（T5-1），MUST NOT 只当成一个 Error */
export type ProviderFailure = 'quota' | 'timeout' | 'http' | 'network' | 'bad-endpoint' | 'unknown';

export class HookProviderError extends Error {
  readonly failure: ProviderFailure;

  constructor(failure: ProviderFailure, message?: string) {
    super(message ?? `代理失败：${failure}`);
    this.name = 'HookProviderError';
    this.failure = failure;
  }
}

export function isProviderError(value: unknown): value is HookProviderError {
  return value instanceof HookProviderError;
}

async function callBackground(
  endpoint: string,
  action: HookRequestAction,
  payload: OutboundPayload,
): Promise<ProxyEnvelope> {
  const message = { type: MSG_HOOK_REQUEST, endpoint, action, payload };
  const response = (await chrome.runtime.sendMessage(message)) as HookRequestResponse | undefined;
  if (!response) throw new HookProviderError('unknown', '代理无响应');
  if (!response.ok) throw new HookProviderError(response.reason, `代理${action}失败：${response.reason}`);
  // background 原样转发服务端响应体：{ok,data,model,promptVersion,tokens}
  const envelope = response.data;
  if (typeof envelope !== 'object' || envelope === null) throw new HookProviderError('unknown', '代理响应不是对象');
  const record = envelope as { ok?: unknown; data?: unknown; model?: unknown; promptVersion?: unknown; reason?: unknown };
  if (record.ok === false) {
    // 服务端自己也会给 reason：额度与超时要能一路传到 UI，别在这里压平成 http
    const reason = record.reason;
    const failure: ProviderFailure =
      reason === 'quota' ? 'quota' : reason === 'timeout' ? 'timeout' : 'http';
    throw new HookProviderError(failure, `代理${action}返回失败：${failure}`);
  }
  return {
    data: record.data,
    model: typeof record.model === 'string' ? record.model : PROXY_MODEL_FALLBACK,
    promptVersion: typeof record.promptVersion === 'string' ? record.promptVersion : PROXY_PROMPT_FALLBACK,
  };
}

/**
 * 服务端只回草稿 {strategy,text,paragraph}：锚点必须由本地窗口补，
 * 这样 quote 一定是原文子串（R01 门禁在本地逐字校验），也避免服务端改写出不存在的段落。
 */
function draftHooks(drafts: unknown, input: HookProviderInput, model: string, promptVersion: string): Hook[] {
  if (!Array.isArray(drafts)) return [];
  const hooks: Hook[] = [];
  for (const draft of drafts) {
    if (typeof draft !== 'object' || draft === null) continue;
    const record = draft as { strategy?: unknown; text?: unknown; paragraph?: unknown };
    if (typeof record.text !== 'string' || record.text.trim().length === 0) continue;
    const strategy = STRATEGY_ORDER.find((item) => item === record.strategy);
    if (!strategy) continue;
    const paragraph = record.paragraph;
    if (typeof paragraph !== 'number' || !Number.isInteger(paragraph)) continue;
    if (paragraph < 1 || paragraph > input.window.length) continue;
    const windowIndex = paragraph - 1;
    const paragraphText = input.window[windowIndex];
    if (paragraphText === undefined || paragraphText.length === 0) continue;
    hooks.push({
      schemaVersion: HOOK_SCHEMA_VERSION,
      contentId: input.contentId,
      progressBucket: input.bucket,
      strategy,
      text: record.text.trim(),
      anchor: { paragraphIdx: input.windowStart + windowIndex, quote: quoteOf(paragraphText) },
      source: 'llm',
      model,
      promptVersion,
      createdAt: 0,
    });
  }
  return hooks;
}

/**
 * 真实模型走这里。第 2 步拿到的张力点只用于本地降级模板；
 * 第 3 步重新发送同一份四字段载荷，由服务端自行重抽张力点，避免把中间量带出站。
 */
export function createProxyProvider(options: ProxyProviderOptions): HookProvider {
  return {
    model: PROXY_MODEL_FALLBACK, // 实际 id 随响应回填到每条 Hook；部署后按留档要求核对
    promptVersion: PROXY_PROMPT_FALLBACK,
    source: 'llm',
    singleShot: true,
    async extractTension(input) {
      const payload = outboundOf(input, options.sessionId);
      if (!payload) throw new Error('出站载荷不合法');
      const { data } = await callBackground(options.endpoint, 'tension', payload);
      const record = (typeof data === 'object' && data !== null ? data : {}) as Partial<TensionPoints>;
      const strings = (value: unknown): string[] =>
        Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
      return {
        turns: strings(record.turns),
        conclusions: strings(record.conclusions),
        counterintuitive: strings(record.counterintuitive),
        evidence: strings(record.evidence),
        controversies: strings(record.controversies),
      };
    },
    async generateHooks(input) {
      const payload = outboundOf(input, options.sessionId);
      if (!payload) throw new Error('出站载荷不合法');
      // 单次生成：服务端返回 { tension, hooks }，张力点只用于本地降级，这里只取草稿
      const envelope = await callBackground(options.endpoint, 'oneshot', payload);
      const data = envelope.data;
      const drafts =
        typeof data === 'object' && data !== null ? (data as { hooks?: unknown }).hooks : undefined;
      return draftHooks(drafts, input, envelope.model, envelope.promptVersion);
    },
    async rewrite(hooks, input) {
      const payload = outboundOf(input, options.sessionId);
      if (!payload) throw new Error('出站载荷不合法');
      const { data } = await callBackground(options.endpoint, 'rewrite', payload);
      if (!Array.isArray(data)) return [];
      return data.flatMap((item): HookRewrite[] => {
        if (typeof item !== 'object' || item === null) return [];
        const record = item as { text?: unknown; title?: unknown };
        if (typeof record.text !== 'string') return [];
        return [typeof record.title === 'string' ? { text: record.text, title: record.title } : { text: record.text }];
      });
    },
  };
}
