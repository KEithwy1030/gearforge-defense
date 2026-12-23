import { defineConfig } from 'vite';
export default defineConfig({
  base: './',
  resolve: {
    alias: {
      // 用官方预压缩包，减小包体与解析时间（2026-12-23 QA 修复：加载优化）
      phaser: 'phaser/dist/phaser.min.js',
    },
  },
});
