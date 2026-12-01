/**
 * 20 段构造事件序列，供 T3-1 离线回放（验收 3-1 命中率、3-2 硬约束）。
 *
 * 构造口径：
 * - 只按 plan §2.2 的表与阈值造事件，不按实现反推——序列先写、检测器后调，避免「教测试」。
 * - 正例 12 段，覆盖五种真实离开姿态（上甩鼠标 / 切后台 / 读到末尾 / 快速回退 / 失焦）。
 * - 反例 8 段，其中 N3、N4 专门造「软信号凑够 0.6 以上但没有硬信号」，这是 3-2 的判定用例。
 * - 时间单位 ms，均从 0 起；回放按 100ms 步长推进（线上 tick 为 500ms）。
 *
 * 已知不可检测项（plan §2.2 明列）：光标是否进入地址栏与「移出窗口」同为 relatedTarget===null，
 * 无法区分，因此不构造「点地址栏但不离开」这类反例——那是规格承认的误报，不是实现缺陷。
 */
import type { IntentEvent } from '../../src/content/intent';

export interface IntentSequence {
  id: string;
  /** 这条序列在模拟什么行为 */
  note: string;
  /** 期望触发次数；0 表示不应触发 */
  expectCount: number;
  events: IntentEvent[];
}

/** 秒 → 毫秒，写序列时只关心秒数 */
const s = (sec: number): number => Math.round(sec * 1000);

export const INTENT_SEQUENCES: readonly IntentSequence[] = [
  {
    id: 'P1',
    note: '读完末尾后甩鼠标去顶栏',
    expectCount: 1,
    events: [
      { kind: 'progress', ts: s(1), progress: 0.3 },
      { kind: 'progress', ts: s(20), progress: 0.99 },
      { kind: 'mouseout', ts: s(21), y: 1, speed: 1500 },
    ],
  },
  {
    id: 'P2',
    note: '读到六成后快速滚回开头，顺手甩出鼠标',
    expectCount: 1,
    events: [
      { kind: 'progress', ts: s(10), progress: 0.62 },
      { kind: 'progress', ts: s(12), progress: 0.03 },
      { kind: 'mouseout', ts: s(12.5), y: 0, speed: 1200 },
    ],
  },
  {
    id: 'P3',
    note: '停在九成、停滞十几秒后读到末尾再甩鼠标',
    expectCount: 1,
    events: [
      { kind: 'progress', ts: s(20), progress: 0.9 },
      { kind: 'stall', ts: s(31), atBottom: false },
      { kind: 'progress', ts: s(32.5), progress: 0.99 },
      { kind: 'mouseout', ts: s(33), y: 1, speed: 1100 },
    ],
  },
  {
    id: 'P4',
    note: '开 DevTools 失焦 5s，同时甩鼠标 + 停滞',
    expectCount: 1,
    events: [
      { kind: 'focus', ts: s(17), state: 'blur' },
      { kind: 'mouseout', ts: s(20), y: 0, speed: 2000 },
      { kind: 'stall', ts: s(21), atBottom: false },
    ],
  },
  {
    id: 'P5',
    note: '切后台 3s 回来，页面已到底且此前停滞',
    expectCount: 1,
    events: [
      { kind: 'visibility', ts: s(20), state: 'hidden' },
      { kind: 'visibility', ts: s(23), state: 'visible' },
      { kind: 'stall', ts: s(23.5), atBottom: false },
      { kind: 'progress', ts: s(24), progress: 0.99 },
    ],
  },
  {
    id: 'P6',
    note: '切后台 2.5s 回来，随即滚回开头',
    expectCount: 1,
    events: [
      { kind: 'progress', ts: s(12), progress: 0.6 },
      { kind: 'visibility', ts: s(12), state: 'hidden' },
      { kind: 'visibility', ts: s(14.5), state: 'visible' },
      { kind: 'progress', ts: s(14.6), progress: 0.02 },
    ],
  },
  {
    id: 'P7',
    note: '切后台 + 停滞 + 回退三连',
    expectCount: 1,
    events: [
      { kind: 'progress', ts: s(20), progress: 0.6 },
      { kind: 'visibility', ts: s(20), state: 'hidden' },
      { kind: 'visibility', ts: s(22.5), state: 'visible' },
      { kind: 'stall', ts: s(22), atBottom: false },
      { kind: 'progress', ts: s(23), progress: 0.01 },
    ],
  },
  {
    id: 'P8',
    note: '上甩速度刚好过阈值（900px/s）、y=2 边界）后离开',
    expectCount: 1,
    events: [
      { kind: 'progress', ts: s(30), progress: 0.99 },
      { kind: 'mouseout', ts: s(30.5), y: 2, speed: 900 },
    ],
  },
  {
    id: 'P9',
    note: '甩出鼠标 + 回退 + 停滞',
    expectCount: 1,
    events: [
      { kind: 'progress', ts: s(10), progress: 0.7 },
      { kind: 'progress', ts: s(11.5), progress: 0.04 },
      { kind: 'stall', ts: s(12), atBottom: false },
      { kind: 'mouseout', ts: s(12.4), y: 1, speed: 1300 },
    ],
  },
  {
    id: 'P10',
    note: '切后台 6s 回来，读到末尾且此前停滞',
    expectCount: 1,
    events: [
      { kind: 'progress', ts: s(18), progress: 0.95 },
      { kind: 'visibility', ts: s(18), state: 'hidden' },
      { kind: 'visibility', ts: s(24), state: 'visible' },
      { kind: 'stall', ts: s(24.2), atBottom: false },
      { kind: 'progress', ts: s(24.5), progress: 0.99 },
    ],
  },
  {
    id: 'P11',
    note: '同一篇读完离开两次，间隔 35s（第二次必须等冷却结束才放行）',
    expectCount: 2,
    events: [
      { kind: 'progress', ts: s(10), progress: 0.99 },
      { kind: 'mouseout', ts: s(10.5), y: 1, speed: 1500 },
      { kind: 'progress', ts: s(45), progress: 0.99 },
      { kind: 'mouseout', ts: s(45.5), y: 1, speed: 1500 },
    ],
  },
  {
    id: 'P12',
    note: '失焦 6s + 上甩 + 读到末尾',
    expectCount: 1,
    events: [
      { kind: 'focus', ts: s(10), state: 'blur' },
      { kind: 'mouseout', ts: s(13), y: 0, speed: 1700 },
      { kind: 'progress', ts: s(14), progress: 0.99 },
    ],
  },
  {
    id: 'N1',
    note: '只读到末尾（单软信号 0.25）',
    expectCount: 0,
    events: [
      { kind: 'progress', ts: s(5), progress: 0.5 },
      { kind: 'progress', ts: s(20), progress: 0.99 },
    ],
  },
  {
    id: 'N2',
    note: '只切后台 3s 再回来（单硬信号 0.30）',
    expectCount: 0,
    events: [
      { kind: 'visibility', ts: s(10), state: 'hidden' },
      { kind: 'visibility', ts: s(13), state: 'visible' },
    ],
  },
  {
    id: 'N3',
    note: '软信号凑到 0.60 但无硬信号：失焦 + 停滞 + 到底（3-2 核心用例）',
    expectCount: 0,
    events: [
      { kind: 'focus', ts: s(10), state: 'blur' },
      { kind: 'stall', ts: s(14), atBottom: false },
      { kind: 'progress', ts: s(14.5), progress: 0.99 },
    ],
  },
  {
    id: 'N4',
    note: '软信号 0.65 但无硬信号：失焦 + 停滞 + 回退',
    expectCount: 0,
    events: [
      { kind: 'progress', ts: s(12), progress: 0.6 },
      { kind: 'focus', ts: s(10), state: 'blur' },
      { kind: 'stall', ts: s(14), atBottom: false },
      { kind: 'progress', ts: s(14.5), progress: 0.02 },
    ],
  },
  {
    id: 'N5',
    note: '鼠标移出但在页面中部（y=520），不是去顶栏',
    expectCount: 0,
    events: [
      { kind: 'progress', ts: s(5), progress: 0.3 },
      { kind: 'mouseout', ts: s(8), y: 520, speed: 1200 },
    ],
  },
  {
    id: 'N6',
    note: '鼠标慢慢移出顶栏（300px/s，不够快）',
    expectCount: 0,
    events: [
      { kind: 'progress', ts: s(10), progress: 0.99 },
      { kind: 'mouseout', ts: s(10.2), y: 1, speed: 300 },
    ],
  },
  {
    id: 'N7',
    note: '切后台仅 1.5s（未满 2s 门槛）+ 停滞',
    expectCount: 0,
    events: [
      { kind: 'visibility', ts: s(10), state: 'hidden' },
      { kind: 'visibility', ts: s(11.5), state: 'visible' },
      { kind: 'stall', ts: s(20), atBottom: false },
    ],
  },
  {
    id: 'N8',
    note: '进度回退但只到 0.40，没到 0.05',
    expectCount: 0,
    events: [
      { kind: 'progress', ts: s(10), progress: 0.62 },
      { kind: 'progress', ts: s(11), progress: 0.4 },
    ],
  },
];
