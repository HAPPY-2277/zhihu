/**
 * 正文切段 + 阅读进度 + 阅读节奏（plan.md §2.1；契约见 docs/contracts.md §1）。
 *
 * 分工约束（docs/p1-division.md §2.2）：本文件只属于成员 B；DOM 生命周期（SPA 切换、实例销毁时机）
 * 归 index.ts。本文件 MUST NOT 监听 popstate / pushState，否则会与 A 的实例管理重复计数。
 *
 * 性能铁律（AGENTS.md §7 E01）：scroll 回调只读 scrollY；scrollHeight / 段落 top 只在解析时与
 * ResizeObserver 触发的帧里读，绝不在滚动回调里读几何属性（强制同步布局）。
 */
import type { AnomalyKind, Paragraph, ReaderHandle, ReaderSnapshot } from '../shared/types';
import {
  ANSWER_SCOPE_SELECTOR,
  ARTICLE_SCOPE_SELECTOR,
  CONTENT_CONTAINER_SELECTORS,
  MIN_PARAGRAPHS,
  NOISE_CONTAINER_SELECTORS,
  PARAGRAPH_SELECTOR,
  SECTION_SELECTORS,
  TITLE_SELECTORS,
  judgeEligibility,
  type EligibilityVerdict,
} from './selectors';

/** 有效段落下限：短于此长度的 <p> 多为图片说明、空行占位（plan.md §2.1） */
export const MIN_PARAGRAPH_CHARS = 20;
/** 速率滑动窗口 */
export const RATE_WINDOW_MS = 15_000;
/** 极快阈值：折算 >2000 字/分，疑似划水（plan.md §2.1） */
export const FAST_CHARS_PER_MIN = 2000;
/** 反复回看阈值：同段落重复进入 ≥3 次 */
export const REVISIT_THRESHOLD = 3;
/** IntersectionObserver 的「算读过」门槛 */
const READ_LINE_RATIO = 0.25;
/** 正文不足时的重试窗口与间隔（知乎正文异步渲染，见 startExtractRetry） */
const EXTRACT_RETRY_DEADLINE_MS = 3000;
const EXTRACT_RETRY_INTERVAL_MS = 200;
/** 滚动到底判定，留 0.5% 余量吸收亚像素误差（1-4 允许 ±1%） */
const BOTTOM_EPSILON = 0.995;
/** 进度加权：滚动比例 0.6 + 已读字符 0.4。纯滚动会漏掉「内容很短但已读完」，纯字符会在长段落后半截失真 */
const SCROLL_WEIGHT = 0.6;
const READ_WEIGHT = 0.4;

// ---------------------------------------------------------------------------
// 纯函数层：可离线单测，无 DOM、无随机、无时间依赖
// ---------------------------------------------------------------------------

/** 折叠连续空白并 trim：知乎正文里大量 &nbsp; 与换行，不折叠会让 chars 口径漂移 */
export function normalizeText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

export interface ParagraphCandidate {
  text: string;
  top: number;
}

/** 由候选文本构造段落数组：过滤过短段落，重排 idx，chars 与 text.length 严格一致 */
export function buildParagraphs(candidates: readonly ParagraphCandidate[]): Paragraph[] {
  const paragraphs: Paragraph[] = [];
  for (const candidate of candidates) {
    const text = normalizeText(candidate.text);
    if (text.length < MIN_PARAGRAPH_CHARS) continue;
    paragraphs.push({
      idx: paragraphs.length,
      text,
      chars: text.length,
      top: Math.round(candidate.top),
    });
  }
  return paragraphs;
}

/** 总字数口径：Σ paragraph.chars，与 buildParagraphs 保持一致，供快照与下限判定共用 */
export function sumChars(paragraphs: readonly Paragraph[]): number {
  return paragraphs.reduce((sum, paragraph) => sum + paragraph.chars, 0);
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

export interface ProgressInput {
  totalChars: number;
  /** 已读字符（单调高水位，回看不清零） */
  charsPassed: number;
  scrollRatio: number;
}

/**
 * 进度 p ∈ [0,1]（验收 1-4）。
 * 底部单独判：滚到底就是读完了，不必等最后几段完全滚出视口，否则永远差几个百分点。
 */
export function computeProgress(input: ProgressInput): number {
  const scroll = clamp01(input.scrollRatio);
  if (scroll >= BOTTOM_EPSILON) return 1;
  if (input.totalChars <= 0) return scroll;

  const read = clamp01(input.charsPassed / input.totalChars);
  return clamp01(SCROLL_WEIGHT * scroll + READ_WEIGHT * read);
}

export interface RateSample {
  ts: number;
  /** 该时刻的累计已读字符 */
  chars: number;
}

/**
 * 15s 滑动窗口字符/秒（保留 1 位小数）。
 * 窗口未满时按实际经过时长折算，避免刚进页面就被算成「极慢」。
 */
export function computeCharsPerSec(
  samples: readonly RateSample[],
  now: number,
  windowMs: number = RATE_WINDOW_MS,
): number {
  if (samples.length === 0) return 0;

  // noUncheckedIndexedAccess 下下标访问是 T | undefined，这里显式收窄，不靠非空断言
  const latest = samples.at(-1);
  let baseline = samples[0];
  if (!latest || !baseline) return 0;

  for (const sample of samples) {
    if (sample.ts <= now - windowMs) baseline = sample;
    else break;
  }

  const elapsedMs = now - baseline.ts;
  if (elapsedMs < 1000) return 0;

  const delta = Math.max(0, latest.chars - baseline.chars);
  return Math.round((delta / (elapsedMs / 1000)) * 10) / 10;
}

export interface AnomalyInput {
  charsPerSec: number;
  /** 距上次已读字符增长过去的时长 */
  stagnantMs: number;
  /** 单段落最多被重复进入的次数 */
  maxReenterCount: number;
  /** 观察总时长，用于压掉开场误判 */
  observedMs: number;
}

/**
 * 阅读节奏异常（plan.md §2.1）。三者互斥，优先级 revisit > fast > slow（docs/contracts.md §1.3）。
 * 停滞必须满一个完整窗口才判，否则打开页面那几百毫秒就会被标成 slow。
 */
export function detectAnomaly(input: AnomalyInput): AnomalyKind | null {
  if (input.maxReenterCount >= REVISIT_THRESHOLD) return 'revisit';
  if (input.charsPerSec * 60 > FAST_CHARS_PER_MIN) return 'fast';
  if (input.observedMs >= RATE_WINDOW_MS && input.stagnantMs >= RATE_WINDOW_MS) return 'slow';
  return null;
}

// ---------------------------------------------------------------------------
// DOM 层：只在解析时与 ResizeObserver 帧里读几何
// ---------------------------------------------------------------------------

export interface ExtractedContent {
  paragraphs: Paragraph[];
  /** 与 paragraphs 一一对应，供 IntersectionObserver observe */
  elements: HTMLElement[];
  degraded: boolean;
  /** 分区名（T4-1），取不到为「未分区」 */
  section: string;
}

function readScrollOffset(doc: Document): number {
  const win = doc.defaultView;
  return win ? win.scrollY : 0;
}

function readHref(doc: Document): string {
  const href = doc.location?.href;
  return typeof href === 'string' ? href : '';
}

function readTitle(doc: Document): string {
  for (const selector of TITLE_SELECTORS) {
    let node: Element | null = null;
    try {
      node = doc.querySelector(selector);
    } catch {
      node = null;
    }
    const text = normalizeText(node?.textContent ?? '');
    if (text.length > 0) return text;
  }
  return normalizeText(doc.title ?? '');
}

export const UNKNOWN_SECTION = '未分区';

/** 分区名只读一次：知乎的专题链接在正文异步渲染前就已存在，不需要跟着段落重试 */
function readSection(doc: Document): string {
  for (const selector of SECTION_SELECTORS) {
    let nodes: Element[] = [];
    try {
      nodes = Array.from(doc.querySelectorAll(selector));
    } catch {
      nodes = [];
    }
    for (const node of nodes) {
      const text = normalizeText(node.textContent ?? '');
      // 话题名一般 2–12 字；超长多半是整块导航，宁可退回未分区
      if (text.length >= 2 && text.length <= 20) return text;
    }
  }
  return UNKNOWN_SECTION;
}

function isInNoiseContainer(el: Element): boolean {
  return NOISE_CONTAINER_SELECTORS.some((selector) => {
    try {
      return el.closest(selector) !== null;
    } catch {
      return false;
    }
  });
}

function collectParagraphs(
  roots: readonly Element[],
  scrollOffset: number,
): { paragraphs: Paragraph[]; elements: HTMLElement[] } {
  const seen = new Set<Element>();
  const candidates: ParagraphCandidate[] = [];
  const elements: HTMLElement[] = [];

  for (const root of roots) {
    let nodes: Element[] = [];
    try {
      nodes = Array.from(root.querySelectorAll(PARAGRAPH_SELECTOR));
    } catch {
      nodes = [];
    }

    for (const node of nodes) {
      // 同一段落可能同时落在 .RichText 与 [class*="RichText"] 里，按节点身份去重
      if (seen.has(node)) continue;
      seen.add(node);
      if (isInNoiseContainer(node)) continue;
      // 外层块（如 li > p、blockquote > p）不重复计数，只留最内层
      if (node.querySelector(PARAGRAPH_SELECTOR)) continue;

      const text = normalizeText(node.textContent ?? '');
      if (text.length < MIN_PARAGRAPH_CHARS) continue;

      const rect = node.getBoundingClientRect();
      candidates.push({ text, top: rect.top + scrollOffset });
      elements.push(node as HTMLElement);
    }
  }

  return { paragraphs: buildParagraphs(candidates), elements };
}

/**
 * 先收窄正文范围：回答页按 URL 里的 answerId 找对应回答卡（data-zop 里带 itemId），
 * 专栏页取正文容器。找不到范围就退回全文档，让候选链自己兜底。
 */
function pickScopeRoots(doc: Document, url: string): Element[] {
  const answerId = /\/answer\/(\d+)/.exec(url)?.[1];
  if (answerId) {
    let items: Element[] = [];
    try {
      items = Array.from(doc.querySelectorAll(ANSWER_SCOPE_SELECTOR));
    } catch {
      items = [];
    }
    const matched = items.find((el) => (el.getAttribute('data-zop') ?? '').includes(answerId));
    const chosen = matched ?? items[0];
    if (chosen) return [chosen];
  }

  try {
    const article = doc.querySelector(ARTICLE_SCOPE_SELECTOR);
    if (article) return [article];
  } catch {
    // 选择器失效时走全文档兜底
  }
  return [];
}

export function extractContent(doc: Document, options: { silent?: boolean } = {}): ExtractedContent {
  const scrollOffset = readScrollOffset(doc);
  const url = readHref(doc);
  const scopes = pickScopeRoots(doc, url);
  // 没有范围就退到全文档：Document 也有 querySelectorAll，行为与原来的全文档候选链一致
  const roots: readonly Element[] = scopes.length > 0 ? scopes : [doc as unknown as Element];

  // 命中了容器但段落数不够，很可能是正文还在渲染：先把命中结果记下来，别急着降级到 body。
  // 只有容器一次都没命中，才说明选择器真的失效（1-8）。
  let hit: { paragraphs: Paragraph[]; elements: HTMLElement[] } | null = null;

  for (const root of roots) {
    for (const selector of CONTENT_CONTAINER_SELECTORS) {
      let matched: Element[] = [];
      try {
        matched = Array.from(root.querySelectorAll(selector));
      } catch {
        matched = [];
      }
      if (matched.length === 0) continue;

      // 丢掉被其它命中节点包含的容器，否则父子容器会把同一批 <p> 数两遍
      const outer = matched.filter(
        (el) => !matched.some((other) => other !== el && other.contains(el)),
      );
      const collected = collectParagraphs(outer, scrollOffset);
      if (collected.paragraphs.length >= MIN_PARAGRAPHS) {
        return { paragraphs: collected.paragraphs, elements: collected.elements, degraded: false, section: readSection(doc) };
      }
      // 空结果（容器查询抛错、或一条正文都没切出来）不算命中，继续往下走
      if (
        collected.paragraphs.length > 0 &&
        (!hit || collected.paragraphs.length > hit.paragraphs.length)
      ) {
        hit = collected;
      }
    }
  }

  if (hit) {
    return { paragraphs: hit.paragraphs, elements: hit.elements, degraded: false, section: readSection(doc) };
  }

  const body = doc.body;
  if (!body) return { paragraphs: [], elements: [], degraded: true, section: readSection(doc) };

  // 降级路径在重试期间会被反复调用，只在首次提示，避免 3s 窗口内刷十几条警告
  if (!options.silent) {
    console.warn('[zhpet] 正文选择器全部落空，已降级到 document.body，正文范围可能偏大');
  }
  const collected = collectParagraphs([body], scrollOffset);
  return { paragraphs: collected.paragraphs, elements: collected.elements, degraded: true, section: readSection(doc) };
}

// ---------------------------------------------------------------------------
// 句柄
// ---------------------------------------------------------------------------

export interface CreateReaderOptions {
  doc: Document;
  /** 由页面实例创建并统一 abort；abort 等价于 destroy */
  signal: AbortSignal;
  onUpdate?: (snapshot: ReaderSnapshot) => void;
}

function clock(): number {
  return Date.now();
}

export function createReader(options: CreateReaderOptions): ReaderHandle {
  const { doc, signal, onUpdate } = options;
  const win = doc.defaultView;

  const url = readHref(doc);
  const title = readTitle(doc);
  // 知乎正文由前端异步渲染：document_idle 时常常只有骨架，长文会被误判成 short（1-3、1-9）。
  // 因此解析结果不是一次定终身，短于下限时在 3s 内重试。
  let extraction = extractContent(doc);
  let section = extraction.section;
  let paragraphs = extraction.paragraphs;
  let elements = extraction.elements;
  let totalChars = sumChars(paragraphs);
  // 降级到 body 只是临时值：正文异步渲染时 body 里全是导航/推荐噪声，而噪声往往也能凑够
  // 段数与字数，一旦据此判定合格就再也不会重新解析（实测回答页拿到 43 段噪声）。
  let settling = extraction.degraded;
  let verdict: EligibilityVerdict = settling
    ? { eligible: false, reason: 'no-content' }
    : judgeEligibility(paragraphs);

  let destroyed = signal.aborted;
  let progress = 0;
  let charsRead = 0;
  let charsPerSec = 0;
  let anomaly: AnomalyKind | null = null;
  let maxReenterCount = 0;

  const startedAt = clock();
  let lastGrowthTs = startedAt;

  const passed = new Set<number>();
  const reading = new Set<number>();
  const reenterCount = new Map<number, number>();
  const indexOf = new Map<Element, number>();
  const samples: RateSample[] = [{ ts: startedAt, chars: 0 }];

  let docHeight = 0;
  let viewportHeight = 0;
  let pendingFrame = 0;
  /** 绑定只做一次：reparse 失败后重复调用不能把 observer 与滚动监听叠加成一堆 */
  let bound = false;
  let retryTimer = 0;
  let ticking = false;

  const own = new AbortController();
  let io: IntersectionObserver | null = null;
  let ro: ResizeObserver | null = null;

  function measure(): void {
    const root = doc.scrollingElement ?? doc.documentElement;
    docHeight = root ? root.scrollHeight : 0;
    viewportHeight = win ? win.innerHeight : 0;
  }

  /**
   * 不可滚动（内容比视口还短）时返回 0 而不是 1：宁可进度偏低，也不能让长文在首帧就跳到 100%
   * （1-4 要求顶部 0%±1%）。这类页面由 charsRead 分量兜底。
   */
  function currentScrollRatio(): number {
    const scrollable = docHeight - viewportHeight;
    if (scrollable <= 0) return 0;
    const scrollTop = win ? win.scrollY : 0;
    return clamp01(scrollTop / scrollable);
  }

  function schedule(fn: () => void): number {
    if (win && typeof win.requestAnimationFrame === 'function') {
      return win.requestAnimationFrame(fn);
    }
    fn();
    return 0;
  }

  function refreshDerived(): void {
    const now = clock();
    charsPerSec = computeCharsPerSec(samples, now);
    anomaly = detectAnomaly({
      charsPerSec,
      stagnantMs: now - lastGrowthTs,
      maxReenterCount,
      observedMs: now - startedAt,
    });
  }

  function getSnapshot(): ReaderSnapshot {
    refreshDerived();
    const snapshot: ReaderSnapshot = {
      url,
      title,
      paragraphCount: paragraphs.length,
      totalChars,
      progress,
      charsPerSec,
      anomaly,
      eligible: verdict.eligible,
    };
    // 契约要求 eligible === false 时 reason 必存在；反向不写空字段，保持快照干净
    if (!verdict.eligible && verdict.reason) snapshot.reason = verdict.reason;
    return snapshot;
  }

  function emit(): void {
    if (destroyed || !onUpdate) return;
    onUpdate(getSnapshot());
  }

  function sumPassedChars(): number {
    let sum = 0;
    for (const idx of passed) sum += paragraphs[idx]?.chars ?? 0;
    return sum;
  }

  function recordSamples(): void {
    const now = clock();
    const seen = sumPassedChars();
    const last = samples.at(-1);

    if (seen > charsRead) {
      charsRead = seen;
      lastGrowthTs = now;
      samples.push({ ts: now, chars: charsRead });
    } else if (last && now - last.ts >= 1000) {
      // 没增长也留一条锚点：否则窗口基线会退到几十秒前，速率被长期平均拉低
      samples.push({ ts: now, chars: charsRead });
    }

    // 丢掉「窗口起点之前」的所有样本，只留最新一条当基线；再老的基线会把速率摊薄
    const cutoff = now - RATE_WINDOW_MS;
    let drop = 0;
    while (drop + 1 < samples.length && (samples[drop + 1]?.ts ?? Infinity) <= cutoff) drop += 1;
    if (drop > 0) samples.splice(0, drop);
  }

  function refreshTops(): void {
    const offset = win ? win.scrollY : 0;
    for (let i = 0; i < elements.length; i += 1) {
      const el = elements[i];
      const paragraph = paragraphs[i];
      if (!el || !paragraph) continue;
      const rect = el.getBoundingClientRect();
      paragraph.top = Math.round(rect.top + offset);
    }
  }

  function recompute(): void {
    if (destroyed) return;
    recordSamples();
    const next = computeProgress({ totalChars, charsPassed: charsRead, scrollRatio: currentScrollRatio() });
    // 单调非减：回看时滚动比例会掉，进度不允许跟着掉（1-4）
    progress = Math.max(progress, next);
    refreshDerived();
    emit();
  }

  function handleEntries(entries: IntersectionObserverEntry[]): void {
    if (destroyed) return;

    for (const entry of entries) {
      const idx = indexOf.get(entry.target);
      if (idx === undefined) continue;

      const aboveViewport = entry.boundingClientRect.bottom <= 0;
      if (aboveViewport) passed.add(idx);
      else passed.delete(idx);

      const nowReading = entry.intersectionRatio >= READ_LINE_RATIO;
      if (nowReading && !reading.has(idx)) {
        reading.add(idx);
        const count = (reenterCount.get(idx) ?? 0) + 1;
        reenterCount.set(idx, count);
        if (count > maxReenterCount) maxReenterCount = count;
      } else if (!nowReading) {
        reading.delete(idx);
      }
    }

    recompute();
  }

  function onScroll(): void {
    if (destroyed || ticking) return;
    ticking = true;
    pendingFrame = schedule(() => {
      ticking = false;
      recompute();
    });
  }

  function bind(): void {
    if (bound || destroyed) return;
    bound = true;
    measure();

    if (typeof IntersectionObserver === 'function' && elements.length > 0) {
      io = new IntersectionObserver(handleEntries, { threshold: [0, 0.25, 0.5, 0.75, 1] });
      elements.forEach((el, idx) => {
        indexOf.set(el, idx);
        io?.observe(el);
      });
    }

    if (typeof ResizeObserver === 'function' && doc.documentElement) {
      ro = new ResizeObserver(() => {
        // 几何只在帧里读，且不在滚动回调里读（E01）
        schedule(() => {
          if (destroyed) return;
          measure();
          refreshTops();
          recompute();
        });
      });
      ro.observe(doc.documentElement);
    }

    if (win) win.addEventListener('scroll', onScroll, { passive: true, signal: own.signal });

    signal.addEventListener('abort', destroy, { once: true });

    // 首帧再量一次：创建时常有图片未撑开，scrollHeight 偏小会让进度虚高
    pendingFrame = schedule(() => {
      if (destroyed) return;
      measure();
      recompute();
    });
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;

    if (retryTimer && win && typeof win.clearTimeout === 'function') {
      win.clearTimeout(retryTimer);
    }
    retryTimer = 0;

    if (io) {
      io.disconnect();
      io = null;
    }
    if (ro) {
      ro.disconnect();
      ro = null;
    }
    if (pendingFrame && win && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(pendingFrame);
    }
    pendingFrame = 0;

    own.abort();
    signal.removeEventListener('abort', destroy);
  }

  /**
   * 重试窗口结束：接受当前最好的解析结果（含降级到 body），转入正常绑定。
   * 窗口只在判定不合格时启用（最多 3s、每 200ms 一次），命中合格即转 bind。
   */
  function finalizeExtraction(): void {
    settling = false;
    verdict = judgeEligibility(paragraphs);
    if (verdict.eligible) bind();
  }

  function startExtractRetry(): void {
    if (!win || typeof win.setTimeout !== 'function' || typeof win.clearTimeout !== 'function') {
      finalizeExtraction();
      return;
    }
    const deadline = clock() + EXTRACT_RETRY_DEADLINE_MS;

    const attempt = (): void => {
      retryTimer = 0;
      if (destroyed) return;

      const next = extractContent(doc, { silent: true });
      const gotRealContainer = !next.degraded && next.paragraphs.length >= MIN_PARAGRAPHS;

      if (gotRealContainer || next.paragraphs.length > paragraphs.length) {
        extraction = next;
        section = next.section;
        paragraphs = next.paragraphs;
        elements = next.elements;
        totalChars = sumChars(paragraphs);
        verdict = judgeEligibility(paragraphs);
      }

      // 只有拿到真容器才立刻绑定；仍是 body 噪声就继续等，窗口到点再认
      if (gotRealContainer) {
        settling = false;
        bind();
        return;
      }
      if (clock() < deadline) retryTimer = win.setTimeout(attempt, EXTRACT_RETRY_INTERVAL_MS);
      else finalizeExtraction();
    };

    retryTimer = win.setTimeout(attempt, EXTRACT_RETRY_INTERVAL_MS);
  }

  // 白名单外的页面没有段落可看；不建 observer，句柄仍可读快照，由调用方决定卸载
  if (!destroyed) {
    if (verdict.eligible) bind();
    else startExtractRetry();
  }

  /**
   * 契约 §1.1 修订（2026-12-01）：T3-3 的未读窗口切片需要原文。
   * 每次返回浅拷贝：调用方可能持有旧数组，若共享同一个可变数组，切片会跟着后续重解析漂移。
   */
  function getParagraphs(): Paragraph[] {
    return paragraphs.slice();
  }

  function getSection(): string {
    return section;
  }

  /**
   * 手动重新解析（T5-1 的重试入口）。解析失败后用户点「重新解析」走这条：
   * 与启动时的重试窗口同一套抽取逻辑，合格就绑定，不合格原样返回，由调用方决定还提不提示。
   */
  function reparse(): ReaderSnapshot {
    if (!destroyed) {
      const next = extractContent(doc, { silent: true });
      extraction = next;
      section = next.section;
      paragraphs = next.paragraphs;
      elements = next.elements;
      totalChars = sumChars(paragraphs);
      verdict = judgeEligibility(paragraphs);
      if (verdict.eligible) {
        settling = false;
        bind();
      }
      emit();
    }
    return getSnapshot();
  }

  return { getSnapshot, getParagraphs, getSection, reparse, destroy };
}
