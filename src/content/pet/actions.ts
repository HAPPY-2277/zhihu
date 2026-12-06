// 碰撞反应（plan §6 T2-6）。鼠标落到桌宠不同部位给不同动作：
// 头 → 蹦跳 + 火箭；身体 → 被挠痒打滚；脚 → 起跑冲刺；手 → 挥手打招呼。
// 除 `classifyZone` 外都是常量表，故意不碰 DOM，方便单测与体积控制。
import type { PetAction, PetZone } from '../../shared/types';

export type { PetAction, PetZone };

/** 落点分区 → 动作。四个区各一种，不随机（否则同一位置点两次表现不同，调试时无法复现） */
export const ACTION_BY_ZONE: Record<PetZone, PetAction> = {
  head: 'bounce',
  body: 'tickle',
  feet: 'run',
  hand: 'wave',
};

export interface ActionSpec {
  /** 调试面板里的中文名，与 GIF 对齐 */
  label: string;
  /**
   * 动作自带的 GIF。前三个是在官方三视图基础上生成的原创动作（见
   * docs/change-requests/pet-interaction-2026-12-03.md §8）；wave 仍是官方打招呼 + CSS 编排。
   */
  gif: string;
  /** 动作时长：等于 GIF 自身时长，播完回六态 */
  durationMs: number;
  /** 触发时桌宠说的短句；空串表示不插话 */
  line: string;
}

export const ACTIONS: Record<PetAction, ActionSpec> = {
  bounce: {
    label: '蹦蹦跳跳',
    gif: '蹦蹦跳跳_320x320_4.5秒_20fps_透明.gif',
    durationMs: 4485,
    line: '哎哟，摸头杀',
  },
  tickle: {
    label: '挠痒打滚',
    gif: '挠痒打滚_320x320_4.5秒_20fps_透明.gif',
    durationMs: 4485,
    line: '哈哈哈别挠了',
  },
  run: {
    label: '起跑冲刺',
    gif: '起跑冲刺_320x320_4.5秒_20fps_透明.gif',
    durationMs: 4485,
    line: '跑两步给你看',
  },
  wave: {
    label: '招手致意',
    gif: '打招呼_4秒_320x320_20fps_透明.gif',
    durationMs: 2600,
    line: '这儿呢，看见你啦',
  },
};

/** 动作全集，供消息边界做白名单校验（与六态 PET_STATES 同风格） */
export const PET_ACTIONS = Object.keys(ACTIONS) as PetAction[];

export function isPetAction(value: unknown): value is PetAction {
  return typeof value === 'string' && (PET_ACTIONS as string[]).includes(value);
}

/** 分区判定用的相对边界（比例，0..1）。数值按 320×320 素材里看山的构图估的 */
const HEAD_BOTTOM = 0.42;
const HAND_TOP = 0.3;
const HAND_BOTTOM = 0.74;
const HAND_SIDE = 0.26;
const FEET_TOP = 0.78;

/**
 * 纯函数：把鼠标在桌宠元素内的相对坐标折成部位。
 * 入参用元素内坐标（clientX - rect.left），宽高取 rect，避免依赖固定 128px（拖拽/缩放都变了）。
 * 判定顺序 head → hand → feet → body：头部优先，因为摸头是最常见的落点；
 * 两侧中段算手（挥手），底部算脚，剩下都算身体。
 */
export function classifyZone(x: number, y: number, width: number, height: number): PetZone {
  const w = width > 0 ? width : 1;
  const h = height > 0 ? height : 1;
  const rx = x / w;
  const ry = y / h;

  if (ry < HEAD_BOTTOM) return 'head';
  if (ry >= FEET_TOP) return 'feet';
  if (ry >= HAND_TOP && ry <= HAND_BOTTOM && (rx < HAND_SIDE || rx > 1 - HAND_SIDE)) return 'hand';
  return 'body';
}
