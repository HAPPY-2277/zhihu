import { defineConfig } from 'vite';

// content 必须是单文件 IIFE：MV3 内容脚本不支持 ESM 入口。
export default defineConfig({
  // T5-2：交付产物不留调试日志；DEBUG 为 false 时 dlog 的调用点整段被消掉
  define: { __ZHPET_DEBUG__: 'false' },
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
