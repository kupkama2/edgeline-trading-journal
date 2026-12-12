import { defineConfig } from 'vite';
import path from 'node:path';
const V = '/home/claude/vendor';
export default defineConfig({
  resolve: {
    alias: {
      'lightweight-charts-line-tools-core': `${V}/lightweight-charts-line-tools-core/dist/lightweight-charts-line-tools-core.js`,
      'lightweight-charts-line-tools-fib-retracement': `${V}/lightweight-charts-line-tools-fib-retracement/dist/lightweight-charts-line-tools-fib-retracement.js`,
      'lightweight-charts-line-tools-long-short-position': `${V}/lightweight-charts-line-tools-long-short-position/dist/lightweight-charts-line-tools-long-short-position.js`,
      'lightweight-charts-line-tools-rectangle': `${V}/lightweight-charts-line-tools-rectangle/dist/lightweight-charts-line-tools-rectangle.js`,
      'lightweight-charts-line-tools-lines': `${V}/lightweight-charts-line-tools-lines/dist/lightweight-charts-line-tools-lines.js`,
      'lightweight-charts': path.resolve('node_modules/lightweight-charts'),
      'tslib': path.resolve('node_modules/tslib'),
    },
    dedupe: ['lightweight-charts'],
  },
  server: { fs: { allow: ['/home/claude'] }, port: 5199 },
  build: { rollupOptions: { input: ['index.html','lt.html','lcd.html','kline.html','oa.html'] } },
});
