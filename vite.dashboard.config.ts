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
      },
    },
  },
});
