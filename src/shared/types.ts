/**
 * P1 接口契约的共享类型。唯一事实源是 docs/contracts.md，本文件与之逐字段对应。
 *
 * 约束（AGENTS.md §5 契约先行）：
 * - 本文件只有类型声明，不得出现 const / function / class / enum —— content、popup、dashboard
 *   三条链都引用它，任何运行时值都会被拖进 content 包（AGENTS.md §4 产物体积限制）。
 * - 只放类型，不放 DOM 操作、不放 reader 实现；DOM 相关签名在 reader.ts 内部声明。
 */

/** 正文段落。top 是文档坐标，解析时算一次，ResizeObserver 触发时刷新（E01 禁止滚动回调里读 offsetTop） */
export interface Paragraph {
  /** 段落序号，0 起，切段后连续 */
  idx: number;
  /** 段落纯文本，已 trim、折叠连续空白 */
  text: string;
  /** text.length，UTF-16 码元，与 totalChars 口径一致 */
  chars: number;
  /** 文档坐标 top（px），与 scrollY 同一坐标系，不含当前滚动偏移 */
  top: number;
}

/** 不注入的原因。popup 需要据此显示「当前页不适用」及理由（p1-division §2.1 T1-7） */
export type IneligibleReason = 'unsupported' | 'short' | 'no-content';

/** 阅读节奏异常，支撑 sleepy 态；三者互斥，优先级 revisit > fast > slow（plan §2.1） */
export type AnomalyKind = 'fast' | 'slow' | 'revisit';

/** 一个页面实例的只读快照，必须纯 JSON 可序列化，不得含 DOM / 函数 / 循环引用 */
export interface ReaderSnapshot {
  url: string;
  title: string;
  /** 有效段落数（已按 chars >= 20 过滤） */
  paragraphCount: number;
  /** Σ paragraph.chars */
  totalChars: number;
  /** 0..1，单调非减 */
  progress: number;
  /** 15s 滑动窗口字符/秒 */
  charsPerSec: number;
  anomaly: AnomalyKind | null;
  /** false 时 reason 必存在 */
  eligible: boolean;
  reason?: IneligibleReason;
}

/** reader 句柄。destroy 幂等，调用后不得再触发 onUpdate */
export interface ReaderHandle {
  getSnapshot(): ReaderSnapshot;
  /**
   * 返回当前正文段落（只读，调用方 MUST NOT 修改）。
   * 契约 §1.1 修订：2026-12-01 新增可选成员，T3-3 的未读窗口切片需要原文；
   * 放在句柄上而不是快照里，因为段落数组不该出现在每 200ms 轮询的消息里。
   */
  getParagraphs?(): Paragraph[];
  /** 当前文章的分区名（T4-1）；取不到时返回「未分区」，不编造 */
  getSection?(): string;
  /** 手动重新解析（T5-1 异常态的重试入口）；实现可选，调用方需判空 */
  reparse?(): ReaderSnapshot;
  destroy(): void;
}

export type ReaderUpdateHandler = (snapshot: ReaderSnapshot) => void;

/** content ↔ popup 请求（docs/contracts.md §1.4） */
export interface ZhpetGetStateRequest {
  type: 'zhpet:get-state';
}

/** content → popup 响应 */
export type ZhpetGetStateResponse =
  | { ok: true; snapshot: ReaderSnapshot }
  | { ok: false; reason: IneligibleReason | 'not-ready' };

/** 引子策略，一条候选一种（plan §2.3 第 3 步） */
export type HookStrategy = 'suspense' | 'counterintuitive' | 'unfinished';

/** 引子来源，用于 UI 与文档标注演示/降级状态（AGENTS.md §6 R06） */
export type HookSource = 'llm' | 'template' | 'fallback';

/** 锚定位置：quote 必须逐字出现在 paragraphIdx 段落的 text 里，由 deterministic.ts 校验 */
export interface HookAnchor {
  paragraphIdx: number;
  quote: string;
}

/** 引子记录，对应 docs/contracts.md §2.2 的 JSON Schema（P3 落 schema.ts 校验） */
export interface Hook {
  schemaVersion: '0.1';
  /** SHA-256(URL 去掉 query) 前 16 位小写 hex */
  contentId: string;
  /** floor(progress * 10)，0..10 */
  progressBucket: number;
  strategy: HookStrategy;
  /** 气泡正文，6..42 字 */
  text: string;
  /** 气泡标题，2..18 字，可选 */
  title?: string;
  anchor: HookAnchor;
  source: HookSource;
  /** 钉版本的模型 id，本地记录，不上送 */
  model?: string;
  promptVersion?: string;
  createdAt: number;
}

/** hookCache:<contentId>:<bucket> 的值 */
export interface HookCacheEntry {
  bucket: number;
  /** 同一次生成的三条候选 */
  hooks: Hook[];
  createdAt: number;
}

/**
 * 出站请求体（§0.7 允许的四个字段，唯一构造出口是 shared/outbound.ts）。
 * 顺序与 outbound.ts 的 OUTBOUND_KEYS 一致，便于对照。
 */
export interface OutboundPayload {
  /** SHA-256(URL 去掉 query) 前 16 位小写 hex */
  contentId: string;
  title: string;
  /** 匿名会话 id（UUID v4），MUST NOT 绑定知乎账号 */
  sessionId: string;
  /** 未读窗口 [p, p+0.35] 的纯文本段落 */
  paragraphs: string[];
}

/** 足迹会话，字段沿用 plan §2.4；正文片段不得落盘（X14） */
export interface FootprintSession {
  contentId: string;
  title: string;
  /** 知乎分区名，如「科技」 */
  section: string;
  startTs: number;
  endTs: number;
  maxProgress: number;
  dwellMs: number;
  paragraphsRead: number;
}

/** footprints:YYYY-MM-DD 的值 */
export interface FootprintDay {
  /** YYYY-MM-DD，本地时区 */
  date: string;
  sessions: FootprintSession[];
}

/**
 * 桌宠六态（plan §1.4）。定义在共享层而非 pet/machine.ts：
 * popup 也要读当前状态（2-1 逐个点按判定），不该为了一个联合类型把状态机拖进 popup 包。
 */
export type PetState = 'greet' | 'idle' | 'wander' | 'working' | 'sleepy' | 'hook';

/**
 * 碰撞区。鼠标碰到桌宠时按落点分区触发不同反应（plan §6 T2-6 交互加分项）。
 * 判定实现见 `content/pet/actions.ts` 的 `classifyZone`，纯函数、可单测。
 */
export type PetZone = 'head' | 'body' | 'feet' | 'hand';

/**
 * 桌宠动作态：与六态（PetState）并列的「表演」层，只由鼠标碰撞或调试面板触发，
 * 不参与阅读驱动的状态机（R03 仍然成立：六态仍只由真实阅读行为驱动）。
 */
export type PetAction = 'bounce' | 'tickle' | 'run' | 'wave';

/** 桌宠位置：距视口右/下的 px。缺省时用右下角默认位（plan §6 T2-5） */
export interface PetPosition {
  right: number;
  bottom: number;
}

/** settings 的值 */
export interface Settings {
  /** 演示模式：预录响应 / 种子数据必须在 UI 标注（R06） */
  demoMode: boolean;
  /** 桌宠总开关，用户可一键关闭（R02） */
  petEnabled: boolean;
  /** 首次告知卡「不再显示」已勾选 */
  noticeAcked: boolean;
  /** 拖拽后的位置；未拖动过则不写该字段（2-4） */
  petPosition?: PetPosition;
  /**
   * 离开守护开关（2026-12-03 增量）：读者切走时是否弹小窗挽留。
   * 缺省视为开启（旧版本写下的 settings 没有这个字段）。
   */
  leaveGuard?: boolean;
  /**
   * 自建代理地址（契约 §3.2 修订：2026-12-01 新增可选字段）。
   * 缺省表示未部署/未配置 → content 侧走本地 mock provider，不发起任何网络请求。
   * 密钥 MUST NOT 出现在扩展侧任何文件（§9）。
   */
  proxyEndpoint?: string;
  /** 契约版本，用于迁移判定 */
  schemaVersion: '0.1';
}

/** storage key 集合（docs/contracts.md §3）。P1 只定名，不实现写入。 */
export type FootprintDayKey = `footprints:${string}`;
export type HookCacheKey = `hookCache:${string}:${number}`;
export type StorageKey = 'settings' | 'sessionId' | FootprintDayKey | HookCacheKey;
