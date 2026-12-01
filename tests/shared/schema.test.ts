import { describe, expect, it } from 'vitest';
import { validateHook } from '../../src/shared/schema';

const valid = {
  schemaVersion: '0.1',
  contentId: '0123456789abcdef',
  progressBucket: 4,
  strategy: 'suspense',
  text: '哎，你这会儿走，后面那段把前面的结论给推翻了。',
  title: '后面有反转',
  anchor: { paragraphIdx: 3, quote: '真正的原因是供给端' },
  source: 'llm',
  createdAt: 1700000000000,
};

function firstError(patch: Record<string, unknown>): string {
  const result = validateHook({ ...valid, ...patch });
  return result.ok ? 'ok' : `${result.errors[0]?.path}:${result.errors[0]?.message}`;
}

describe('引子 Schema 校验', () => {
  it('合法对象通过，且原样返回', () => {
    const result = validateHook(valid);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.hook.text).toBe(valid.text);
  });

  it('缺必填字段被拒', () => {
    expect(firstError({ anchor: undefined })).toContain('anchor');
  });

  it('多出未定义字段被拒（additionalProperties: false）', () => {
    expect(firstError({ extra: '模型夹带' })).toBe('extra:未定义的字段');
  });

  it('枚举与格式错误被拒', () => {
    expect(firstError({ strategy: 'funny' })).toContain('strategy');
    expect(firstError({ source: 'gpt' })).toContain('source');
    expect(firstError({ schemaVersion: '0.2' })).toContain('schemaVersion');
    expect(firstError({ contentId: 'XYZ' })).toContain('contentId');
    expect(firstError({ progressBucket: 11 })).toContain('progressBucket');
  });

  it('长度约束被拒', () => {
    expect(firstError({ text: '太短' })).toContain('text');
    expect(firstError({ title: '一'.repeat(19) })).toContain('title');
  });

  it('锚定结构错误被拒', () => {
    expect(firstError({ anchor: { paragraphIdx: -1, quote: '真正的原因是供给端' } })).toContain('paragraphIdx');
    expect(firstError({ anchor: { paragraphIdx: 0, quote: '短' } })).toContain('quote');
    expect(firstError({ anchor: { paragraphIdx: 0, quote: '真正的原因是供给端', extra: 1 } })).toContain(
      'anchor.extra',
    );
  });

  it('可选字段类型错误被拒', () => {
    expect(firstError({ model: 123 })).toContain('model');
    expect(firstError({ promptVersion: {} })).toContain('promptVersion');
  });

  it('非对象输入被拒', () => {
    expect(validateHook(null).ok).toBe(false);
    expect(validateHook('hook').ok).toBe(false);
  });
});
