/**
 * 引子七步流水线（plan §2.3 / T3-3，验收 3-3、3-8）。
 *
 * 七步各是一个独立函数、独立日志、独立超时（plan §2.3 的硬要求），顺序：
 *   1 slice  未读窗口切片 [p, p+0.35]
 *   2 tension 张力点抽取（provider）
 *   3 generate 三条策略各出一条（provider）
 *   4 gate   确定性门禁（shared/deterministic.ts，含 Schema 校验）
 *   5 rewrite 人格化改写（provider，轻量）
 *   6 cache  key = contentId + floor(p*10)
 *   7 degrade 超时 2.5s → 预抽张力点 + 模板 → 保底真诚版
 *
 * 两处刻意的结构选择：
 * - 缓存放在 2–5 外面：规格里的第 6 步指的是「独立一层」，而命中必须发生在调用模型之前，
 *   否则缓存一点用都没有。因此实际执行顺序是 1 → 6(查) → 2..5 → 6(写)。
 * - 降级也放在外面：它包住 2–6，任何一步抛错/超预算都从这里落到模板与保底版，保证永远有输出（E09）。
 *
 * 本文件 MUST NOT 直接 fetch、MUST NOT 读 DOM：模型调用与网络都在 provider 里，
 * 这样「超时」「异常」「门禁全拒」三类失败都能在离线单测里构造出来（3-8 的三场景）。
 */
import type { Hook, HookAnchor, HookCacheEntry, HookSource, HookStrategy, Paragraph } from '../shared/types';
import {
  extractRevealTokens,
  findVoiceViolation,
  gateHooks,
  isLengthOk,
  leaksRevealToken,
} from '../shared/deterministic';
import { HOOK_SCHEMA_VERSION, validateHook } from '../shared/schema';
import { restInTenths, isProviderError, type HookProvider, type HookProviderInput, type HookRewrite, type TensionPoints } from './hook-provider';

/** 未读窗口跨度：只看后文 35%，不喂全文（既省 token，也缩小剧透面与出站面） */
export const WINDOW_SPAN = 0.35;
/** 整条链的硬预算（E09）。超了就降级，不允许「再等等」 */
export const PIPELINE_BUDGET_MS = 2500;
/** 每步预算：三者相加 2.3s，给调度留 200ms 余量 */
export const STEP_BUDGET_MS = { tension: 900, generate: 1000, rewrite: 400 } as const;
/**
 * 单次生成（直答）预算：直答单次实测 1.9–2.6s（只出草稿），无法塞进 2.5s 的三步链。
 * 这条模式下张力点与草稿由同一次调用返回，跳过独立的 tension / rewrite 两步。
 */
export const SINGLE_PIPELINE_BUDGET_MS = 4000;
export const SINGLE_STEP_BUDGET_MS = 3800;
/** 一次最多三条候选（契约 §2.1） */
export const MAX_HOOKS = 3;
/** 保底真诚版：不假装知道后文写了什么，只承认「你还没看完」 */
export const FALLBACK_TEXT = '还剩一些没看，要不先别急着关？';
/** 单次生成模式下送给 provider 的空张力点（服务端会用自己的抽取结果，不读它） */
const EMPTY_TENSION: TensionPoints = {
  turns: [],
  conclusions: [],
  counterintuitive: [],
  evidence: [],
  controversies: [],
};

export type StepName = 'slice' | 'cache' | 'tension' | 'generate' | 'schema' | 'gate' | 'rewrite';
/**
 * 降级理由。T5-1 起把 quota（额度耗尽）从 provider-error 里拆出来：
 * 两者的提示语不同——额度问题要用户去换配置，普通失败只需要重试。
 */
export type DegradeReason = 'no-window' | 'timeout' | 'quota' | 'provider-error' | 'schema' | 'gate';

export interface StepLog {
  step: StepName;
  ms: number;
  ok: boolean;
  /** 只记计数与状态，MUST NOT 记正文（§0.7：日志不含内容） */
  note?: string;
}

export interface HookRunResult {
  hooks: Hook[];
  /** 实际产出来源；空结果记 fallback */
  source: HookSource;
  cached: boolean;
  degrade: DegradeReason | null;
  /** 本次切片范围，调试与留档用 */
  window: { from: number; to: number };
  steps: StepLog[];
}

export interface HookCache {
  get(key: string): HookCacheEntry | null;
  set(key: string, entry: HookCacheEntry): void;
}

export interface HookRunInput {
  contentId: string;
  title: string;
  /** 0..1，reader 的单调进度 */
  progress: number;
  paragraphs: readonly Paragraph[];
}

export interface HookPipelineDeps {
  provider: HookProvider;
  cache: HookCache;
  now?: () => number;
  /** 每步一条日志；默认不打，测试与机器取数时注入 */
  log?: (entry: StepLog) => void;
}

export interface HookPipeline {
  run(input: HookRunInput): Promise<HookRunResult>;
}

class TimeoutError extends Error {
  constructor() {
    super('step-timeout');
    this.name = 'TimeoutError';
  }
}

function isTimeout(error: unknown): boolean {
  return error instanceof TimeoutError;
}

/** 把一步的异常收成降级理由：超时 / 额度 / 其余都算提供方失败（3-8 的三场景口径不变） */
function degradeOf(error: unknown): DegradeReason {
  if (isTimeout(error)) return 'timeout';
  if (isProviderError(error)) {
    if (error.failure === 'quota') return 'quota';
    if (error.failure === 'timeout') return 'timeout';
  }
  return 'provider-error';
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

/** 进度桶：floor(p*10)，p=1 时为 10（契约 §0 通用约定） */
export function bucketOf(progress: number): number {
  return Math.min(10, Math.max(0, Math.floor(clamp01(progress) * 10)));
}

export function hookCacheKey(contentId: string, bucket: number): string {
  return `${contentId}:${bucket}`;
}

/**
 * 未读窗口 [p, p+0.35]。下界用 floor、上界用 ceil，保证窗口至少一段——
 * 段数少时窗口会退化成 1 段，也比空窗口强（空窗口只能不说话）。
 */
export function sliceWindow(paragraphs: readonly Paragraph[], progress: number): { from: number; to: number } {
  const total = paragraphs.length;
  if (total === 0) return { from: 0, to: 0 };
  const p = clamp01(progress);
  const from = Math.min(total - 1, Math.floor(p * total));
  const to = Math.max(from + 1, Math.min(total, Math.ceil((p + WINDOW_SPAN) * total)));
  return { from, to };
}

/** 内存缓存：同一页面实例内命中，够跑通与做 3-6 的时序基线；落盘留给 T3-6 */
export function createMemoryHookCache(): HookCache {
  const store = new Map<string, HookCacheEntry>();
  return {
    get(key) {
      return store.get(key) ?? null;
    },
    set(key, entry) {
      store.set(key, entry);
      // 单页最多 11 个桶，超过 32 条说明 key 拼错了，裁剪最早的几条兜底
      if (store.size > 32) {
        const oldest = store.keys().next();
        if (!oldest.done) store.delete(oldest.value);
      }
    },
  };
}

/** 模板降级的三条文案。与 mock 的差别：这里不假设存在张力的具体内容，只说「有东西没说完」 */
const TEMPLATE_TEXT: Record<HookStrategy, string> = {
  suspense: '还剩{rest}没看，后头还有段转折没摊开。',
  counterintuitive: '还剩{rest}，后面那个说法跟直觉拧着。',
  unfinished: '作者留了个话头没接，就在下面几段。',
};

function anchorAt(paragraph: Paragraph): HookAnchor {
  const chars = Array.from(paragraph.text);
  return { paragraphIdx: paragraph.idx, quote: chars.slice(0, Math.min(24, chars.length)).join('') };
}

function pickAnchors(window: readonly Paragraph[]): Paragraph[] {
  if (window.length === 0) return [];
  const mid = Math.floor(window.length / 2);
  const picks = [window[0], window[mid], window[window.length - 1]];
  return picks.filter((item): item is Paragraph => item !== undefined);
}

/**
 * 第 7 步的第二级：用已抽到的张力点 + 模板出三条。
 * 张力点为空也照样出——模板文案本身不依赖具体张力，只依赖「还有后文」这个事实。
 */
export function buildTemplateHooks(args: {
  contentId: string;
  bucket: number;
  progress: number;
  window: readonly Paragraph[];
  tension: TensionPoints | null;
  now: number;
}): Hook[] {
  const rest = restInTenths(args.progress);
  const anchors = pickAnchors(args.window);
  const strategies: readonly HookStrategy[] = ['suspense', 'counterintuitive', 'unfinished'];
  return strategies.flatMap((strategy, index) => {
    const anchor = anchors[index];
    if (!anchor) return [];
    return [
      {
        schemaVersion: HOOK_SCHEMA_VERSION,
        contentId: args.contentId,
        progressBucket: args.bucket,
        strategy,
        text: TEMPLATE_TEXT[strategy].replace('{rest}', rest),
        anchor: anchorAt(anchor),
        source: 'template' as const,
        model: 'degrade-template-v1',
        promptVersion: 'degrade-p0',
        createdAt: args.now,
      },
    ];
  });
}

/** 第 7 步的第三级：保底真诚版。只有一条，不假装知道后文，也不编造转折 */
export function buildFallbackHook(args: {
  contentId: string;
  bucket: number;
  window: readonly Paragraph[];
  now: number;
}): Hook[] {
  const longest = [...args.window].sort((a, b) => b.chars - a.chars)[0];
  if (!longest) return [];
  return [
    {
      schemaVersion: HOOK_SCHEMA_VERSION,
      contentId: args.contentId,
      progressBucket: args.bucket,
      strategy: 'unfinished',
      text: FALLBACK_TEXT,
      anchor: anchorAt(longest),
      source: 'fallback',
      model: 'fallback-v1',
      promptVersion: 'fallback-p0',
      createdAt: args.now,
    },
  ];
}

/** 超时包装。不取消底层任务（Web Crypto / fetch 都有各自的 abort），只保证流水线不被拖死 */
async function within<T>(ms: number, task: () => Promise<T>): Promise<T> {  if (ms <= 0) throw new TimeoutError();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new TimeoutError()), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function createHookPipeline(deps: HookPipelineDeps): HookPipeline {
  const now = deps.now ?? (() => Date.now());
  const provider = deps.provider;

  async function run(input: HookRunInput): Promise<HookRunResult> {
    const steps: StepLog[] = [];
    const startedAt = now();
    const bucket = bucketOf(input.progress);
    const { from, to } = sliceWindow(input.paragraphs, input.progress);

    const record = (entry: StepLog): void => {
      steps.push(entry);
      deps.log?.(entry);
    };

    record({ step: 'slice', ms: now() - startedAt, ok: to > from, note: `#${from}..${to - 1}` });

    const finish = (hooks: Hook[], degrade: DegradeReason | null, cached = false): HookRunResult => ({
      hooks: hooks.slice(0, MAX_HOOKS),
      source: hooks[0]?.source ?? 'fallback',
      cached,
      degrade,
      window: { from, to },
      steps,
    });

    // 没有后文可切：宁可不说，也不编（plan §0.6.3 / 3-8 的「不编造」底线）
    if (to <= from) return finish([], 'no-window');

    // 第 6 步（查）：命中直接返回，端到端 ≤200ms 靠的就是这条快路径
    const cacheStart = now();
    const key = hookCacheKey(input.contentId, bucket);
    const hit = deps.cache.get(key);
    record({ step: 'cache', ms: now() - cacheStart, ok: hit !== null, note: hit ? 'hit' : 'miss' });
    if (hit && hit.hooks.length > 0) return finish(hit.hooks, null, true);

    const windowParagraphs = input.paragraphs.slice(from, to);
    const windowText = windowParagraphs.map((paragraph) => paragraph.text).join('\n');
    const providerInput: HookProviderInput = {
      contentId: input.contentId,
      bucket,
      progress: clamp01(input.progress),
      title: input.title,
      window: windowParagraphs.map((paragraph) => paragraph.text),
      windowStart: from,
    };
    const singleShot = provider.singleShot === true;
    const deadline = startedAt + (singleShot ? SINGLE_PIPELINE_BUDGET_MS : PIPELINE_BUDGET_MS);
    const tokens = extractRevealTokens(windowText);

    /** 每步统一入口：log + 剩余预算裁剪，超预算立即抛 TimeoutError 交给降级 */
    async function step<T>(name: StepName, budget: number, task: () => Promise<T>): Promise<T> {
      const stepStart = now();
      try {
        const value = await within(Math.min(budget, deadline - stepStart), task);
        record({ step: name, ms: now() - stepStart, ok: true });
        return value;
      } catch (error) {
        record({ step: name, ms: now() - stepStart, ok: false, note: isTimeout(error) ? 'timeout' : 'error' });
        throw error;
      }
    }

    function gate(candidates: Hook[]): Hook[] {
      const gateStart = now();
      const result = gateHooks(candidates, input.paragraphs, { windowText });
      record({
        step: 'gate',
        ms: now() - gateStart,
        ok: result.accepted.length > 0,
        note: `取 ${result.accepted.length} / 拒 ${result.rejected.length}`,
      });
      return result.accepted;
    }

    /** Schema 硬校验（T3-5）：不合法返回空数组，由上层重试一次 |
     *  这里不抛错——「模型胡说」是常态，不是异常 */
    function validate(raw: unknown[]): Hook[] {
      const schemaStart = now();
      const hooks: Hook[] = [];
      for (const item of raw) {
        const checked = validateHook(item);
        if (checked.ok) hooks.push(checked.hook);
      }
      record({
        step: 'schema',
        ms: now() - schemaStart,
        ok: hooks.length > 0,
        note: `${hooks.length}/${raw.length}`,
      });
      return hooks;
    }

    function applyRewrite(hooks: Hook[], rewrites: HookRewrite[]): Hook[] {
      return hooks.flatMap((hook, index) => {
        const next = rewrites[index];
        if (!next || typeof next.text !== 'string') return [hook];
        const text = next.text.trim();
        // 改写只允许微调措辞：长度/语气/剧透三条硬线仍要过，过了才替换
        if (!isLengthOk(text) || findVoiceViolation(text) || leaksRevealToken(text, tokens)) return [hook];
        const title = typeof next.title === 'string' ? next.title : hook.title;
        return [title ? { ...hook, text, title } : { ...hook, text }];
      });
    }

    let tension: TensionPoints | null = null;
    let hooks: Hook[] = [];
    let degrade: DegradeReason | null = null;

    try {
      // 单次生成没有独立的第 2 步：张力点由同一次调用返回，失败时降级模板不带张力点
      const extracted = singleShot
        ? EMPTY_TENSION
        : await step('tension', STEP_BUDGET_MS.tension, () => provider.extractTension(providerInput));
      tension = singleShot ? null : extracted;

      let parsed: Hook[] = [];
      // E08：不合法重试 1 次；两次都不合法才算失败，且必须走降级而不是静默
      for (let attempt = 0; attempt < 2 && parsed.length === 0; attempt += 1) {
        const generateBudget = singleShot ? SINGLE_STEP_BUDGET_MS : STEP_BUDGET_MS.generate;
        const raw = await step('generate', generateBudget, () =>
          provider.generateHooks({ ...providerInput, tension: extracted }),
        );
        parsed = validate(raw);
      }
      if (parsed.length === 0) {
        degrade = 'schema';
      } else {
        const accepted = gate(parsed);
        if (accepted.length === 0) degrade = 'gate';
        else if (singleShot) {
          // 直答没有独立改写：草稿已经过门禁，直接用
          hooks = accepted;
        } else {
          try {
            const rewrites = await step('rewrite', STEP_BUDGET_MS.rewrite, () => provider.rewrite(accepted, providerInput));
            hooks = applyRewrite(accepted, rewrites);
          } catch {
            // 改写是轻量润色，失败就用门禁通过的原稿：这一步不值得拖垮整条链
            hooks = accepted;
          }
        }
      }
    } catch (error) {
      degrade = degradeOf(error);
    }

    if (hooks.length === 0) {
      // 第 7 步：先模板（有张力点更好，没有也能出），再保底真诚版
      const templateCandidates = buildTemplateHooks({
        contentId: input.contentId,
        bucket,
        progress: input.progress,
        window: windowParagraphs,
        tension,
        now: now(),
      });
      hooks = gate(templateCandidates);
      if (hooks.length === 0) {
        const fallback = buildFallbackHook({
          contentId: input.contentId,
          bucket,
          window: windowParagraphs,
          now: now(),
        });
        hooks = fallback.filter((hook) => isLengthOk(hook.text) && !findVoiceViolation(hook.text));
        degrade = degrade ?? 'gate';
      }
    }

    if (hooks.length > 0) {
      deps.cache.set(key, { bucket, hooks, createdAt: now() });
    }

    return finish(hooks, degrade);
  }

  return { run };
}
