// 把根目录 manifest.json 放进 dist：dist 才是可加载的扩展根，manifest 仍留在仓库根便于评审。
import { copyFileSync } from 'node:fs';
import { resolve } from 'node:path';

copyFileSync(resolve(import.meta.dirname, '..', 'manifest.json'), resolve(import.meta.dirname, '..', 'dist', 'manifest.json'));
console.log('copied manifest.json -> dist/manifest.json');
