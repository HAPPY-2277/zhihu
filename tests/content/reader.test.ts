/**
 * reader.ts 的单测。纯函数部分对应 1-4（进度）；createReader 的用例只验契约不变量
 * （docs/contracts.md §1.5），真实页面表现仍以 1-3/1-4 的浏览器实测为准。
 *
 * 为什么用假 DOM：P1 的 vitest 还没装（A3 待批），而契约不变量（destroy 幂等、销毁后不回调、
 * 快照可序列化）必须现在就能回归；假 DOM 只实现 reader 实际用到的 8 个成员。
 */
import { describe, expect, it } from 'vitest';
import type { ReaderSnapshot } from '../../src/shared/types';
import {
  ANSWER_SCOPE_SELECTOR,
  CONTENT_CONTAINER_SELECTORS,
  PARAGRAPH_SELECTOR,
  TITLE_SELECTORS,
} from '../../src/content/selectors';
import {
  MIN_PARAGRAPH_CHARS,
  buildParagraphs,
  clamp01,
  computeCharsPerSec,
  computeProgress,
  createReader,
  detectAnomaly,
  extractContent,
  normalizeText,
} from '../../src/content/reader';

// ---------------------------------------------------------------------------
// 假 DOM
// ---------------------------------------------------------------------------

class FakeElement {
  textContent: string;
  paragraphs: FakeElement[] = [];
  /** 置 true 后 closest 返回外壳节点，模拟段落落在 header/nav 里 */
  inNoise = false;
  /** 置 true 后 querySelectorAll 抛错，模拟页面结构异常 */
  broken = false;
  /** 置 true 后 closest 抛错，模拟选择器失效 */
  closestThrows = false;
  private top: number;
  private readonly height: number;

  constructor(text = '', top = 0, height = 100) {
    this.textContent = text;
    this.top = top;
    this.height = height;
  }

  getBoundingClientRect(): DOMRect {
    return { top: this.top, bottom: this.top + this.height } as DOMRect;
  }

  setTop(top: number): void {
    this.top = top;
  }

  closest(): Element | null {
    if (this.closestThrows) throw new Error('broken closest');
    return this.inNoise ? ({ tagName: 'HEADER' } as unknown as Element) : null;
  }

  contains(): boolean {
    return false;
  }

  /** 块级节点判嵌套用：假元素没有子节点结构，一律当作最内层 */
  querySelector(): Element | null {
    return this.nested;
  }

  /** 置非空后代表「外层块」，正文应只留内层，不重复计数 */
  nested: Element | null = null;

  /** 用作回答卡等外层节点时，里面挂的正文容器 */
  innerContainers: FakeElement[] = [];
  attributes: Record<string, string> = {};

  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }

  querySelectorAll(selector: string): Element[] {
    if (this.broken) throw new Error('broken container');
    if (this.innerContainers.length > 0 && CONTENT_CONTAINER_SELECTORS.includes(selector)) {
      return this.innerContainers as unknown as Element[];
    }
    return selector === PARAGRAPH_SELECTOR ? (this.paragraphs as unknown as Element[]) : [];
  }
}

class FakeWindow {
  scrollY: number;
  innerHeight: number;
  private frames: Array<() => void> = [];
  private readonly listeners = new Map<string, Array<() => void>>();

  constructor(innerHeight: number, scrollY: number) {
    this.innerHeight = innerHeight;
    this.scrollY = scrollY;
  }

  addEventListener(type: string, listener: () => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(): void {
    // reader 通过 AbortSignal 解绑，这里不需要真删
  }

  requestAnimationFrame(callback: () => void): number {
    this.frames.push(callback);
    return this.frames.length;
  }

  cancelAnimationFrame(): void {
    // 队列在 flush 时会检查 destroyed，无需真取消
  }

  flushFrames(): void {
    const pending = this.frames;
    this.frames = [];
    for (const frame of pending) frame();
  }

  // 正文重试解析用到的定时器：手动 runTimers 推进，避免测试里真的等 200ms
  private timers = new Map<number, () => void>();
  private nextTimer = 1;

  setTimeout(callback: () => void): number {
    const id = this.nextTimer;
    this.nextTimer += 1;
    this.timers.set(id, callback);
    return id;
  }

  clearTimeout(id: number): void {
    this.timers.delete(id);
  }

  pendingTimers(): number {
    return this.timers.size;
  }

  runTimers(): void {
    const pending = Array.from(this.timers.values());
    this.timers.clear();
    for (const callback of pending) callback();
  }

  scrollTo(y: number): void {
    this.scrollY = y;
    for (const listener of this.listeners.get('scroll') ?? []) listener();
  }
}

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];

  /** 取最近创建的那个：tsconfig 开了 noUncheckedIndexedAccess，直接下标是 T | undefined */
  static latest(): FakeIntersectionObserver {
    const observer = FakeIntersectionObserver.instances.at(-1);
    if (!observer) throw new Error('FakeIntersectionObserver 尚未创建');
    return observer;
  }

  readonly targets: Element[] = [];
  disconnected = false;
  private readonly callback: (entries: IntersectionObserverEntry[]) => void;

  constructor(callback: (entries: IntersectionObserverEntry[]) => void) {
    this.callback = callback;
    FakeIntersectionObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.targets.push(target);
  }

  unobserve(): void {
    // 用例不依赖
  }

  disconnect(): void {
    this.disconnected = true;
  }

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }

  emit(entries: IntersectionObserverEntry[]): void {
    this.callback(entries);
  }
}

/** 只实现 reader 用到的 observe / disconnect，用来验 E01 的「几何只在 RO 帧里读」这条路径 */
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];

  disconnected = false;
  private readonly callback: () => void;

  constructor(callback: () => void) {
    this.callback = callback;
    FakeResizeObserver.instances.push(this);
  }

  observe(): void {
    // 用例手动 emit，不依赖真实布局
  }

  unobserve(): void {
    // 用例不依赖
  }

  disconnect(): void {
    this.disconnected = true;
  }

  emit(): void {
    this.callback();
  }
}

interface FakeDocOptions {
  paragraphs?: Array<{ text: string; top?: number }>;
  containers?: boolean;
  title?: string;
  href?: string;
  scrollHeight?: number;
  innerHeight?: number;
  scrollY?: number;
  withBody?: boolean;
  /** 置 true 后标题选择器抛错，用于验证回落到 document.title */
  titleThrows?: boolean;
  /** 置 true 后文档没有 location / documentElement，模拟极端残缺文档 */
  bareDocument?: boolean;
}

function createFakeDoc(options: FakeDocOptions = {}) {
  const paragraphs = (options.paragraphs ?? []).map(
    (item, index) => new FakeElement(item.text, item.top ?? index * 200),
  );
  const container = new FakeElement();
  container.paragraphs = paragraphs;

  const win = new FakeWindow(options.innerHeight ?? 800, options.scrollY ?? 0);
  const href = options.href ?? 'https://www.zhihu.com/question/1/answer/2';

  const doc = {
    location: options.bareDocument ? null : { href },
    title: options.title ?? '测试标题',
    body: options.withBody === false ? null : container,
    documentElement: options.bareDocument ? null : { scrollHeight: options.scrollHeight ?? 5000 },
    scrollingElement: null,
    defaultView: win,
    querySelectorAll(selector: string): Element[] {
      if (options.containers === false) return [];
      return CONTENT_CONTAINER_SELECTORS.includes(selector) ? [container as unknown as Element] : [];
    },
    querySelector(selector: string): Element | null {
      if (options.titleThrows) throw new Error('broken title selector');
      const title = options.title;
      if (!title) return null;
      return TITLE_SELECTORS.includes(selector) ? (new FakeElement(title) as unknown as Element) : null;
    },
  };

  return { doc: doc as unknown as Document, win, paragraphs, container };
}

function withIntersectionObserver(run: () => void): void {
  const host = globalThis as unknown as { IntersectionObserver?: unknown };
  const previous = host.IntersectionObserver;
  host.IntersectionObserver = FakeIntersectionObserver;
  FakeIntersectionObserver.instances = [];
  try {
    run();
  } finally {
    host.IntersectionObserver = previous;
    FakeIntersectionObserver.instances = [];
  }
}

function withResizeObserver(run: () => void): void {
  const host = globalThis as unknown as { ResizeObserver?: unknown };
  const previous = host.ResizeObserver;
  host.ResizeObserver = FakeResizeObserver;
  FakeResizeObserver.instances = [];
  try {
    run();
  } finally {
    host.ResizeObserver = previous;
    FakeResizeObserver.instances = [];
  }
}

function makeEntries(
  targets: readonly Element[],
  decide: (index: number) => { bottom: number; ratio: number },
): IntersectionObserverEntry[] {
  return targets.map((target, index) => {
    const { bottom, ratio } = decide(index);
    return {
      target,
      boundingClientRect: { top: bottom - 100, bottom } as DOMRectReadOnly,
      intersectionRatio: ratio,
      isIntersecting: ratio > 0,
      intersectionRect: {} as DOMRectReadOnly,
      rootBounds: null,
      time: 0,
    } as unknown as IntersectionObserverEntry;
  });
}

const longText = (label: string, chars = 100) => `${label}${'字'.repeat(chars - label.length)}`;
const tenParagraphs = () =>
  Array.from({ length: 10 }, (_, index) => ({ text: longText(`p${index}`) }));

// ---------------------------------------------------------------------------
// 纯函数
// ---------------------------------------------------------------------------

describe('normalizeText', () => {
  it('折叠连续空白并 trim', () => {
    expect(normalizeText('  一段\n\n  文字\t带空白  ')).toBe('一段 文字 带空白');
    expect(normalizeText('\u00a0\u00a0')).toBe('');
  });
});

describe('buildParagraphs', () => {
  it('过滤短段落，idx 连续，chars 与 text.length 一致', () => {
    const paragraphs = buildParagraphs([
      { text: '太短', top: 10 },
      { text: 'x'.repeat(MIN_PARAGRAPH_CHARS), top: 20 },
      { text: `  ${'y'.repeat(MIN_PARAGRAPH_CHARS + 10)}  `, top: 30.6 },
    ]);

    expect(paragraphs).toHaveLength(2);
    expect(paragraphs.map((p) => p.idx)).toEqual([0, 1]);
    expect(paragraphs[0]?.chars).toBe(MIN_PARAGRAPH_CHARS);
    expect(paragraphs[1]?.chars).toBe(MIN_PARAGRAPH_CHARS + 10);
    expect(paragraphs[1]?.top).toBe(31);
  });

  it('空输入返回空数组', () => {
    expect(buildParagraphs([])).toEqual([]);
  });
});

describe('computeProgress', () => {
  it('顶部为 0', () => {
    expect(computeProgress({ totalChars: 1000, charsPassed: 0, scrollRatio: 0 })).toBe(0);
  });

  it('到底即 100%（含 ±1% 余量内）', () => {
    expect(computeProgress({ totalChars: 1000, charsPassed: 0, scrollRatio: 1 })).toBe(1);
    expect(computeProgress({ totalChars: 1000, charsPassed: 0, scrollRatio: 0.996 })).toBe(1);
  });

  it('中段按 0.6 滚动 + 0.4 已读加权', () => {
    expect(computeProgress({ totalChars: 1000, charsPassed: 500, scrollRatio: 0.5 })).toBeCloseTo(0.5, 5);
    expect(computeProgress({ totalChars: 1000, charsPassed: 1000, scrollRatio: 0 })).toBeCloseTo(0.4, 5);
  });

  it('无正文时退回滚动比例', () => {
    expect(computeProgress({ totalChars: 0, charsPassed: 0, scrollRatio: 0.42 })).toBeCloseTo(0.42, 5);
  });

  it('越界与非法输入被夹紧', () => {
    expect(computeProgress({ totalChars: 1000, charsPassed: 9999, scrollRatio: 0.9 })).toBeLessThanOrEqual(1);
    expect(computeProgress({ totalChars: 1000, charsPassed: -50, scrollRatio: -1 })).toBe(0);
    expect(clamp01(Number.NaN)).toBe(0);
  });
});

describe('computeCharsPerSec', () => {
  it('按窗口内增量折算', () => {
    const samples = [
      { ts: 0, chars: 0 },
      { ts: 5000, chars: 100 },
      { ts: 20000, chars: 700 },
    ];
    // 基线取 ts<=5000 的最后一条，窗口 15s，增量 600
    expect(computeCharsPerSec(samples, 20000)).toBeCloseTo(40, 5);
  });

  it('窗口未满按实际经过时长折算', () => {
    expect(computeCharsPerSec([{ ts: 0, chars: 0 }, { ts: 2000, chars: 200 }], 2000)).toBeCloseTo(100, 5);
  });

  it('样本不足 1 秒返回 0，避免开场爆表', () => {
    expect(computeCharsPerSec([{ ts: 0, chars: 0 }, { ts: 400, chars: 400 }], 400)).toBe(0);
  });

  it('无样本或零增量返回 0', () => {
    expect(computeCharsPerSec([], 10000)).toBe(0);
    expect(computeCharsPerSec([{ ts: 0, chars: 100 }, { ts: 16000, chars: 100 }], 16000)).toBe(0);
  });

  it('字符数回退时不出现负速率', () => {
    expect(computeCharsPerSec([{ ts: 0, chars: 500 }, { ts: 16000, chars: 100 }], 16000)).toBe(0);
  });
});

describe('detectAnomaly', () => {
  it('revisit 优先级高于 fast', () => {
    expect(
      detectAnomaly({ charsPerSec: 100, stagnantMs: 0, maxReenterCount: 3, observedMs: 60000 }),
    ).toBe('revisit');
  });

  it('折算超过 2000 字/分判 fast', () => {
    expect(
      detectAnomaly({ charsPerSec: 34, stagnantMs: 0, maxReenterCount: 1, observedMs: 60000 }),
    ).toBe('fast');
    expect(
      detectAnomaly({ charsPerSec: 33, stagnantMs: 0, maxReenterCount: 1, observedMs: 60000 }),
    ).toBeNull();
  });

  it('停滞满一个窗口才判 slow', () => {
    expect(
      detectAnomaly({ charsPerSec: 0, stagnantMs: 15000, maxReenterCount: 1, observedMs: 15000 }),
    ).toBe('slow');
    expect(
      detectAnomaly({ charsPerSec: 0, stagnantMs: 5000, maxReenterCount: 1, observedMs: 5000 }),
    ).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 切段降级（1-8 的离线侧）
// ---------------------------------------------------------------------------

describe('extractContent', () => {
  it('候选链命中时不降级', () => {
    const { doc } = createFakeDoc({ paragraphs: tenParagraphs() });
    const result = extractContent(doc);
    expect(result.degraded).toBe(false);
    expect(result.paragraphs).toHaveLength(10);
    expect(result.paragraphs[0]?.top).toBe(0);
  });

  it('候选链全落空时降级到 body 并打日志', () => {
    const { doc } = createFakeDoc({ paragraphs: tenParagraphs(), containers: false });
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(' '));
    };
    try {
      const result = extractContent(doc);
      expect(result.degraded).toBe(true);
      expect(result.paragraphs).toHaveLength(10);
    } finally {
      console.warn = originalWarn;
    }
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('降级到 document.body');
  });

  it('连 body 都没有时返回空段落，不抛错', () => {
    const { doc } = createFakeDoc({ paragraphs: tenParagraphs(), containers: false, withBody: false });
    expect(extractContent(doc).paragraphs).toEqual([]);
  });

  it('噪声外壳里的段落与过短段落不进入正文', () => {
    const { doc, paragraphs } = createFakeDoc({ paragraphs: tenParagraphs() });
    const noisy = paragraphs[0];
    const short = paragraphs[1];
    if (!noisy || !short) throw new Error('段落夹具不足');
    noisy.inNoise = true;
    short.textContent = '太短';
    const result = extractContent(doc);
    expect(result.paragraphs).toHaveLength(8);
    expect(result.elements).toHaveLength(8);
  });

  it('容器查询抛错时降级到 body，不崩页面', () => {
    const { doc, paragraphs, container } = createFakeDoc({ paragraphs: tenParagraphs() });
    // body 与候选容器分离：容器查询抛错后仍能从 body 拿到正文
    const body = new FakeElement();
    body.paragraphs = paragraphs;
    (doc as unknown as { body: unknown }).body = body;
    container.broken = true;
    const result = extractContent(doc);
    expect(result.degraded).toBe(true);
    expect(result.paragraphs).toHaveLength(10);
  });

  it('文档级查询全部抛错时仍降级到 body', () => {
    const { doc } = createFakeDoc({ paragraphs: tenParagraphs() });
    (doc as unknown as { querySelectorAll: () => Element[] }).querySelectorAll = () => {
      throw new Error('broken doc');
    };
    const result = extractContent(doc);
    expect(result.degraded).toBe(true);
    expect(result.paragraphs).toHaveLength(10);
  });
});

// ---------------------------------------------------------------------------
// 句柄契约（docs/contracts.md §1.5）
// ---------------------------------------------------------------------------

describe('createReader 契约', () => {
  it('快照字段齐全且可 JSON 序列化', () => {
    withIntersectionObserver(() => {
      const { doc, win } = createFakeDoc({ paragraphs: tenParagraphs(), title: '一篇长文' });
      const reader = createReader({ doc, signal: new AbortController().signal });
      win.flushFrames();

      const snapshot: ReaderSnapshot = reader.getSnapshot();
      expect(snapshot.title).toBe('一篇长文');
      expect(snapshot.paragraphCount).toBe(10);
      expect(snapshot.totalChars).toBe(1000);
      expect(snapshot.progress).toBe(0);
      expect(snapshot.eligible).toBe(true);
      expect('reason' in snapshot).toBe(false);
      expect(snapshot.anomaly).toBeNull();

      const roundTrip = JSON.parse(JSON.stringify(snapshot)) as ReaderSnapshot;
      expect(roundTrip).toEqual(snapshot);
      reader.destroy();
    });
  });

  it('每次调用返回新对象', () => {
    withIntersectionObserver(() => {
      const { doc } = createFakeDoc({ paragraphs: tenParagraphs() });
      const reader = createReader({ doc, signal: new AbortController().signal });
      expect(reader.getSnapshot()).not.toBe(reader.getSnapshot());
      reader.destroy();
    });
  });

  it('顶部 0% → 中段 ≈50% → 底部 100%，且单调非减', () => {
    withIntersectionObserver(() => {
      const { doc, win, paragraphs } = createFakeDoc({ paragraphs: tenParagraphs() });
      const updates: ReaderSnapshot[] = [];
      const reader = createReader({
        doc,
        signal: new AbortController().signal,
        onUpdate: (snapshot) => updates.push(snapshot),
      });
      win.flushFrames();
      expect(reader.getSnapshot().progress).toBe(0);

      const observer = FakeIntersectionObserver.latest();
      const targets = paragraphs as unknown as Element[];

      // 前 5 段滚出视口上方 → 已读 500 字；滚动到一半
      observer.emit(
        makeEntries(targets.slice(0, 5), () => ({ bottom: -20, ratio: 0 })),
      );
      win.scrollTo(2100);
      win.flushFrames();
      expect(reader.getSnapshot().progress).toBeCloseTo(0.5, 2);

      // 回看：进度不允许下降
      win.scrollTo(600);
      win.flushFrames();
      expect(reader.getSnapshot().progress).toBeCloseTo(0.5, 2);

      // 全部读完并到底 → 100%
      observer.emit(
        makeEntries(targets.slice(5), () => ({ bottom: -20, ratio: 0 })),
      );
      win.scrollTo(4200);
      win.flushFrames();
      expect(reader.getSnapshot().progress).toBe(1);

      const series = updates.map((item) => item.progress);
      for (let i = 1; i < series.length; i += 1) {
        const previous = series[i - 1];
        const current = series[i];
        if (previous === undefined || current === undefined) throw new Error('进度序列出现空洞');
        expect(current).toBeGreaterThanOrEqual(previous);
      }
      reader.destroy();
    });
  });

  it('destroy 幂等，且销毁后不再回调', () => {
    withIntersectionObserver(() => {
      const { doc, win } = createFakeDoc({ paragraphs: tenParagraphs() });
      let callbacks = 0;
      const reader = createReader({
        doc,
        signal: new AbortController().signal,
        onUpdate: () => {
          callbacks += 1;
        },
      });
      win.flushFrames();
      const before = callbacks;

      expect(() => reader.destroy()).not.toThrow();
      expect(() => reader.destroy()).not.toThrow();

      win.scrollTo(2000);
      win.flushFrames();
      expect(callbacks).toBe(before);
      expect(reader.getSnapshot().paragraphCount).toBe(10);
    });
  });

  it('外部 signal abort 等价于 destroy', () => {
    withIntersectionObserver(() => {
      const { doc, win } = createFakeDoc({ paragraphs: tenParagraphs() });
      const controller = new AbortController();
      let callbacks = 0;
      createReader({
        doc,
        signal: controller.signal,
        onUpdate: () => {
          callbacks += 1;
        },
      });
      win.flushFrames();
      const before = callbacks;

      controller.abort();
      win.scrollTo(2000);
      win.flushFrames();
      expect(callbacks).toBe(before);
    });
  });

  it('短文不建 observer，reason 为 short', () => {
    withIntersectionObserver(() => {
      const { doc } = createFakeDoc({
        paragraphs: [{ text: longText('a') }, { text: longText('b') }],
      });
      const reader = createReader({ doc, signal: new AbortController().signal });
      const snapshot = reader.getSnapshot();
      expect(snapshot.eligible).toBe(false);
      expect(snapshot.reason).toBe('short');
      expect(FakeIntersectionObserver.instances).toHaveLength(0);
      reader.destroy();
    });
  });

  it('已 abort 的 signal 不建 observer', () => {
    withIntersectionObserver(() => {
      const { doc } = createFakeDoc({ paragraphs: tenParagraphs() });
      const controller = new AbortController();
      controller.abort();
      const reader = createReader({ doc, signal: controller.signal });
      expect(FakeIntersectionObserver.instances).toHaveLength(0);
      reader.destroy();
    });
  });

  it('重复进入同一段落累计到阈值后判 revisit', () => {
    withIntersectionObserver(() => {
      const { doc, paragraphs } = createFakeDoc({ paragraphs: tenParagraphs() });
      const reader = createReader({ doc, signal: new AbortController().signal });
      const observer = FakeIntersectionObserver.latest();
      const first = (paragraphs as unknown as Element[])[0];
      if (!first) throw new Error('段落夹具为空');

      for (let round = 0; round < 3; round += 1) {
        observer.emit(makeEntries([first], () => ({ bottom: 100, ratio: 0.6 })));
        observer.emit(makeEntries([first], () => ({ bottom: 300, ratio: 0 })));
      }

      expect(reader.getSnapshot().anomaly).toBe('revisit');
      reader.destroy();
    });
  });

  it('ResizeObserver 帧里刷新段落 top 并重算进度，销毁时断开', () => {
    withIntersectionObserver(() => {
      withResizeObserver(() => {
        const { doc, win, paragraphs } = createFakeDoc({
          paragraphs: tenParagraphs(),
          scrollHeight: 5000,
          innerHeight: 800,
        });
        const reader = createReader({ doc, signal: new AbortController().signal });
        win.flushFrames();
        expect(reader.getSnapshot().progress).toBe(0);

        // 图片撑开 / 内容变短后，同一 scrollY 的滚动比例上升；RO 回调应当重算而不是等滚动事件
        (doc.documentElement as unknown as { scrollHeight: number }).scrollHeight = 1600;
        win.scrollTo(400);
        for (let i = 0; i < paragraphs.length; i += 1) paragraphs[i]?.setTop(i * 150);

        const observer = FakeResizeObserver.instances.at(-1);
        if (!observer) throw new Error('ResizeObserver 未创建');
        observer.emit();
        win.flushFrames();

        expect(reader.getSnapshot().progress).toBeGreaterThan(0);
        reader.destroy();
        expect(observer.disconnected).toBe(true);
      });
    });
  });

  it('内容比视口短时滚动分量记 0，不直接判 100%', () => {
    withIntersectionObserver(() => {
      const { doc, win } = createFakeDoc({
        paragraphs: tenParagraphs(),
        scrollHeight: 400,
        innerHeight: 800,
      });
      const reader = createReader({ doc, signal: new AbortController().signal });
      win.flushFrames();
      win.scrollTo(100);
      win.flushFrames();
      expect(reader.getSnapshot().progress).toBe(0);
      reader.destroy();
    });
  });

  it('没有 defaultView 的文档也能给出快照，不抛错', () => {
    withIntersectionObserver(() => {
      const { doc } = createFakeDoc({ paragraphs: tenParagraphs() });
      (doc as unknown as { defaultView: null }).defaultView = null;
      const reader = createReader({ doc, signal: new AbortController().signal });
      const snapshot = reader.getSnapshot();
      expect(snapshot.eligible).toBe(true);
      expect(snapshot.progress).toBe(0);
      expect(snapshot.paragraphCount).toBe(10);
      reader.destroy();
    });
  });

  it('正文异步渲染时，重试解析后转为合格', () => {
    withIntersectionObserver(() => {
      withResizeObserver(() => {
        const { doc, win, container } = createFakeDoc({ paragraphs: [] });
        const reader = createReader({ doc, signal: new AbortController().signal });
        expect(reader.getSnapshot().eligible).toBe(false);

        // 模拟 React 渲染完成：正文节点这时才出现
        container.paragraphs = tenParagraphs().map(
          (item, index) => new FakeElement(item.text, index * 100),
        );
        win.runTimers();

        const snapshot = reader.getSnapshot();
        expect(snapshot.eligible).toBe(true);
        expect(snapshot.paragraphCount).toBe(10);
        expect(FakeIntersectionObserver.instances.length).toBe(1);
        reader.destroy();
      });
    });
  });

  it('标题选择器抛错时回落到 document.title', () => {
    withIntersectionObserver(() => {
      const { doc } = createFakeDoc({ paragraphs: tenParagraphs(), titleThrows: true });
      const reader = createReader({ doc, signal: new AbortController().signal });
      expect(reader.getSnapshot().title).toBe('测试标题');
      reader.destroy();
    });
  });

  it('closest 抛错时该段落不被误判为外壳噪声', () => {
    const { doc, paragraphs } = createFakeDoc({ paragraphs: tenParagraphs() });
    const first = paragraphs[0];
    if (!first) throw new Error('段落夹具为空');
    first.closestThrows = true;
    expect(extractContent(doc).paragraphs).toHaveLength(10);
  });

  it('回答页只取 URL 对应的回答卡，不把同页其它回答算进正文', () => {
    const makeRich = (texts: string[]): FakeElement => {
      const rich = new FakeElement();
      rich.paragraphs = texts.map((text, index) => new FakeElement(text, index * 100));
      return rich;
    };
    const ownItem = new FakeElement();
    ownItem.attributes['data-zop'] = '{"itemId":"111"}';
    ownItem.innerContainers = [makeRich(['甲'.repeat(60), '乙'.repeat(60), '丙'.repeat(60)])];
    const otherItem = new FakeElement();
    otherItem.attributes['data-zop'] = '{"itemId":"222"}';
    otherItem.innerContainers = [makeRich(tenParagraphs().map((item) => item.text))];

    const doc = {
      location: { href: 'https://www.zhihu.com/question/1/answer/111' },
      title: '测试标题',
      body: otherItem,
      documentElement: { scrollHeight: 5000 },
      scrollingElement: null,
      defaultView: null,
      querySelectorAll: (selector: string) =>
        selector === ANSWER_SCOPE_SELECTOR ? [ownItem, otherItem] : [],
      querySelector: () => null,
    };

    const result = extractContent(doc as unknown as Document);
    expect(result.paragraphs).toHaveLength(3);
    expect(result.paragraphs[0]?.chars).toBe(60);
  });

  it('外层块不重复计数（li > p 只算内层）', () => {
    const { doc, paragraphs } = createFakeDoc({ paragraphs: tenParagraphs() });
    const outer = paragraphs[0];
    if (!outer) throw new Error('段落夹具为空');
    outer.nested = { tagName: 'P' } as unknown as Element;
    expect(extractContent(doc).paragraphs).toHaveLength(9);
  });

  it('残缺文档（无 location / documentElement）也能给出快照', () => {
    withIntersectionObserver(() => {
      const { doc } = createFakeDoc({ paragraphs: tenParagraphs(), bareDocument: true });
      const reader = createReader({ doc, signal: new AbortController().signal });
      const snapshot = reader.getSnapshot();
      expect(snapshot.url).toBe('');
      expect(snapshot.progress).toBe(0);
      reader.destroy();
    });
  });

  it('destroy 会清掉未触发的重试定时器', () => {
    withIntersectionObserver(() => {
      const { doc, win } = createFakeDoc({ paragraphs: [] });
      const reader = createReader({ doc, signal: new AbortController().signal });
      expect(win.pendingTimers()).toBe(1);
      reader.destroy();
      expect(win.pendingTimers()).toBe(0);
    });
  });
});
