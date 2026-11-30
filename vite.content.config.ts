import { defineConfig } from 'vite';

// content 必须是单文件 IIFE：MV3 内容脚本不支持 ESM 入口。
export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome120',
    minify: 'oxc',
    sourcemap: false,
    lib: {
      entry: 'src/content/index.ts',
      name: 'ZhpetContent',
      formats: ['iife'],
      fileName: () => 'content.js',
    },
  },
});
