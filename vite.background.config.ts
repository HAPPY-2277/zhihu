import { defineConfig } from 'vite';

// service worker 单独打成 IIFE：与 content 共用 Vite 链，避免 MV3 对 ESM 入口的限制。
export default defineConfig({
  define: { __ZHPET_DEBUG__: 'false' },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'chrome120',
    minify: 'oxc',
    sourcemap: false,
    lib: {
      entry: 'src/background/index.ts',
      name: 'ZhpetBackground',
      formats: ['iife'],
      fileName: () => 'background.js',
    },
  },
});
