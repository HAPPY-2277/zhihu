// 正文与阅读状态契约 v0.1（docs/p1-division.md §3.1）。
// 归属 B：本版为 A 侧编译所需的契约落盘，字段以 B 复核后的版本为准。

export interface Paragraph {
  idx: number;
  text: string;
  chars: number;
  top: number; // 文档坐标，解析时算一次，ResizeObserver 时刷新
}

export type IneligibleReason = 'unsupported' | 'short' | 'no-content';

export interface ReaderSnapshot {
  url: string;
  title: string;
  paragraphCount: number;
  totalChars: number;
  progress: number;      // 0..1
  charsPerSec: number;   // 15s 滑动窗口
  anomaly: 'fast' | 'slow' | 'revisit' | null;
  eligible: boolean;
  reason?: IneligibleReason;
}
