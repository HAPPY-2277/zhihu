/**
 * 引子结构校验（plan §2.3 / T3-5，契约见 docs/contracts.md §2.2）。
 *
 * 不引第三方校验库（A3 未批新增依赖）：Schema 只有十几条约束，手写足够，
 * 且错误信息要能直接进日志排查，通用库的报错反而更难读。
 */
import type { Hook, HookSource, HookStrategy } from './types';

export const HOOK_SCHEMA_VERSION = '0.1' as const;

const STRATEGIES: readonly HookStrategy[] = ['suspense', 'counterintuitive', 'unfinished'];
const SOURCES: readonly HookSource[] = ['llm', 'template', 'fallback'];
const REQUIRED_KEYS = [
  'schemaVersion',
  'contentId',
  'progressBucket',
  'strategy',
  'text',
  'anchor',
  'source',
  'createdAt',
] as const;
const OPTIONAL_KEYS = ['title', 'model', 'promptVersion'] as const;

export interface SchemaError {
  path: string;
  message: string;
}

export type SchemaResult = { ok: true; hook: Hook } | { ok: false; errors: SchemaError[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown, min: number, max: number): boolean {
  if (typeof value !== 'string') return false;
  const length = Array.from(value).length;
  return length >= min && length <= max;
}

/** 校验单条引子。additionalProperties: false —— 多出来的键一律拒绝，避免模型夹带字段 */
export function validateHook(value: unknown): SchemaResult {
  const errors: SchemaError[] = [];
  if (!isRecord(value)) return { ok: false, errors: [{ path: '', message: '不是对象' }] };

  const allowed = new Set<string>([...REQUIRED_KEYS, ...OPTIONAL_KEYS]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) errors.push({ path: key, message: '未定义的字段' });
  }
  for (const key of REQUIRED_KEYS) {
    if (!(key in value)) errors.push({ path: key, message: '缺少必填字段' });
  }
  if (errors.length > 0) return { ok: false, errors };

  if (value.schemaVersion !== HOOK_SCHEMA_VERSION) {
    errors.push({ path: 'schemaVersion', message: `应为 ${HOOK_SCHEMA_VERSION}` });
  }
  if (typeof value.contentId !== 'string' || !/^[0-9a-f]{16}$/.test(value.contentId)) {
    errors.push({ path: 'contentId', message: '应为 16 位小写 hex' });
  }
  if (
    typeof value.progressBucket !== 'number' ||
    !Number.isInteger(value.progressBucket) ||
    value.progressBucket < 0 ||
    value.progressBucket > 10
  ) {
    errors.push({ path: 'progressBucket', message: '应为 0..10 的整数' });
  }
  if (typeof value.strategy !== 'string' || !STRATEGIES.includes(value.strategy as HookStrategy)) {
    errors.push({ path: 'strategy', message: '不在枚举内' });
  }
  if (!isText(value.text, 6, 42)) errors.push({ path: 'text', message: '应为 6..42 字' });
  if (value.title !== undefined && !isText(value.title, 2, 18)) {
    errors.push({ path: 'title', message: '应为 2..18 字' });
  }
  if (typeof value.source !== 'string' || !SOURCES.includes(value.source as HookSource)) {
    errors.push({ path: 'source', message: '不在枚举内' });
  }
  if (typeof value.createdAt !== 'number' || !Number.isFinite(value.createdAt) || value.createdAt < 0) {
    errors.push({ path: 'createdAt', message: '应为非负数字' });
  }
  if (value.model !== undefined && typeof value.model !== 'string') {
    errors.push({ path: 'model', message: '应为字符串' });
  }
  if (value.promptVersion !== undefined && typeof value.promptVersion !== 'string') {
    errors.push({ path: 'promptVersion', message: '应为字符串' });
  }

  const anchor = value.anchor;
  if (!isRecord(anchor)) {
    errors.push({ path: 'anchor', message: '应为对象' });
  } else {
    for (const key of Object.keys(anchor)) {
      if (key !== 'paragraphIdx' && key !== 'quote') errors.push({ path: `anchor.${key}`, message: '未定义的字段' });
    }
    if (
      typeof anchor.paragraphIdx !== 'number' ||
      !Number.isInteger(anchor.paragraphIdx) ||
      anchor.paragraphIdx < 0
    ) {
      errors.push({ path: 'anchor.paragraphIdx', message: '应为非负整数' });
    }
    if (!isText(anchor.quote, 6, 60)) errors.push({ path: 'anchor.quote', message: '应为 6..60 字' });
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, hook: value as unknown as Hook };
}
