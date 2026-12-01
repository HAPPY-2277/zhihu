// 把六段 GIF 放进 dist：素材必须与扩展同源，content script 才能用 chrome.runtime.getURL 拿到。
// 素材本体只读（AGENTS.md §9：字节级不动），这里只做整目录复制。
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const from = resolve(root, 'assets', 'liukanshan');
const to = resolve(root, 'dist', 'assets', 'liukanshan');

if (!existsSync(from)) {
  console.error(`素材目录缺失：${from}`);
  process.exit(1);
}
mkdirSync(to, { recursive: true });
cpSync(from, to, { recursive: true });
console.log('copied assets/liukanshan -> dist/assets/liukanshan');
