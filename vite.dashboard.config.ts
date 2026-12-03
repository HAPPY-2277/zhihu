import { defineConfig } from 'vite';

// dashboard 与 popup 都是普通 HTML 入口；P1 只建壳，不写业务。
export default defineConfig({
  root: 'src',
  base: './',
  build: {
    outDir: '../dist',
    emptyOutDir: false,
    target: 'chrome120',
    assetsDir: 'assets',
    rollupOptions: {
      input: {
        dashboard: 'src/dashboard/index.html',
        popup: 'src/popup/index.html',
        // 离开守护小窗：独立 popup 窗口的入口页（2026-12-03 增量）
        guard: 'src/guard/index.html',
      },
    },
  },
});
