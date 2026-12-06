import { describe, expect, it } from 'vitest';
import { parseLeaveTarget, LEAVE_URL_MAX_CHARS } from '../../src/shared/leave-target';

const HERE = 'https://zhuanlan.zhihu.com/p/670000000';

function parse(href: string | null | undefined, extra: { target?: string; download?: string } = {}) {
  return parseLeaveTarget({ href, currentHref: HERE, ...extra });
}

describe('点击算不算离开', () => {
  it('外链 → 拦，记下绝对地址', () => {
    expect(parse('https://example.com/a?b=1')).toEqual({ url: 'https://example.com/a?b=1', newTab: false });
  });

  it('相对路径按当前页解析', () => {
    expect(parse('/question/123/answer/456')?.url).toBe('https://zhuanlan.zhihu.com/question/123/answer/456');
  });

  it('同页锚点 / 只改 hash → 不拦', () => {
    expect(parse('#comments')).toBeNull();
    expect(parse(`${HERE}#comments`)).toBeNull();
  });

  it('指向自己 → 不拦', () => {
    expect(parse(HERE)).toBeNull();
  });

  it('同站另一页 → 拦', () => {
    expect(parse('https://www.zhihu.com/question/1')).toEqual({
      url: 'https://www.zhihu.com/question/1',
      newTab: false,
    });
  });

  it('target=_blank → 记为新标签页', () => {
    expect(parse('https://example.com/x', { target: '_blank' })).toEqual({
      url: 'https://example.com/x',
      newTab: true,
    });
  });

  it('下载链接不拦（那不是去看下一页）', () => {
    expect(parse('https://example.com/a.pdf', { download: '' })).toBeNull();
  });

  it('非网页协议一律放行', () => {
    expect(parse('javascript:void(0)')).toBeNull();
    expect(parse('mailto:a@b.com')).toBeNull();
    expect(parse('tel:10086')).toBeNull();
  });

  it('空 href / 非法地址 → 不拦', () => {
    expect(parse(null)).toBeNull();
    expect(parse('')).toBeNull();
    expect(parse('http://[bad')).toBeNull();
  });

  it('超长地址不拦（防止拿 URL 当载荷）', () => {
    const long = `https://example.com/${'a'.repeat(LEAVE_URL_MAX_CHARS)}`;
    expect(parse(long)).toBeNull();
  });

  it('当前地址读不出来时仍按绝对地址拦下', () => {
    const target = parseLeaveTarget({ href: 'https://example.com/z', currentHref: 'not a url' });
    expect(target?.url).toBe('https://example.com/z');
  });
});
