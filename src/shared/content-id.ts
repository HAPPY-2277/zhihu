/**
 * contentId 生成（契约 docs/contracts.md §2.2）：SHA-256(URL 去掉 query) 前 16 位小写 hex。
 *
 * 为什么用哈希而不是知乎的 answerId：缓存 key 与出站载荷都要带它，哈希不暴露「用户在看哪篇」这一层
 * 语义（虽然 URL 本身已在页面里），且换域名/加参数不会让同一篇文章的缓存失效。
 *
 * Web Crypto 在 content script（https 页面）与 Node 22 测试环境都可用，不引第三方哈希库（A3 未批）。
 */

/** contentId 长度：16 位 hex，改长度属破坏性变更（契约 §2.4 第 4 条） */
export const CONTENT_ID_HEX_LEN = 16;

/** 去掉 query 与 hash，保留 path；解析失败时退回手工截断，绝不把整串 query 喂进哈希 */
export function canonicalUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    const cut = url.split(/[?#]/)[0];
    return cut ?? '';
  }
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  let hex = '';
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

export async function contentIdFromUrl(url: string): Promise<string> {
  const hex = await sha256Hex(canonicalUrl(url));
  return hex.slice(0, CONTENT_ID_HEX_LEN);
}
