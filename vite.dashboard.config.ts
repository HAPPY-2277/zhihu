import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// dashboard 与 popup 都是普通 HTML 入口：dashboard 用 React + Three.js，popup 仍是原生 TS。
export default defineConfig({
  root: 'src',
  base: './',
  plugins: [react()],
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
