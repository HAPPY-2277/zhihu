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
      },
    },
  },
});
