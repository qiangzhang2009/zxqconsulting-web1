import path from "path"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"
import { visualizer } from "rollup-plugin-visualizer"

/**
 * Vite 构建配置
 *
 * 性能优化要点：
 * 1. lucide-react 单独切分 - 400+ 图标按需使用，避免污染主 bundle
 * 2. GSAP 单独切分 - 加载大但仅 5 个组件使用
 * 3. i18n runtime 单独切分
 * 4. ANALYZE=1 时生成 stats.html（dist/bundle-stats.html）
 * 5. chunkSizeWarningLimit 设为 800 抑制误报
 */

// 按包大小切分，避免大依赖混入主 bundle
const manualChunks = (id: string): string | undefined => {
  if (!id.includes('node_modules')) return undefined;
  const pkg = (name:string)=> id.includes(`/node_modules/${name}/`)&& !id.includes(`/node_modules/${name}/node_modules/`);
  // react only exact packages (avoid matching react-* libs into vendor-react)
  if (pkg('react')||pkg('react-dom')||pkg('scheduler')) return 'vendor-react';
  if (pkg('react-router-dom')||pkg('react-router')) return 'vendor-router';
  if (id.includes('/node_modules/gsap')) return 'vendor-gsap';
  if (pkg('i18next')||pkg('react-i18next')||pkg('i18next-http-backend')||pkg('i18next-browser-languagedetector')) return 'vendor-i18n';
  if (id.includes('/node_modules/lucide-react')) return 'vendor-lucide';
  if (id.includes('/node_modules/@radix-ui/')) return 'vendor-radix';
  if (pkg('recharts')) return 'vendor-charts';
  if (id.includes('/node_modules/matter-js')) return 'vendor-matter';
  return undefined;
};
const isAnalyze = process.env.ANALYZE === '1';

export default defineConfig(({ mode }) => ({
  base: '/',
  plugins: [
    react(),
    ...(isAnalyze
      ? [
          visualizer({
            filename: 'dist/bundle-stats.html',
            open: false,
            gzipSize: true,
            brotliSize: true,
            template: 'treemap',
          }),
        ]
      : []),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    // 本地开发时 /api/* 在 vite 没有对应 worker, 直接请求会 404。
    // 代理到线上站点, 让本地开发与生产行为一致。
    proxy: {
      "/api": {
        target: "https://www.zxqconsulting.com",
        changeOrigin: true,
        secure: true,
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        entryFileNames: 'assets/index-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        manualChunks,
      },
    },
    chunkSizeWarningLimit: 300,
    sourcemap: mode !== 'production',
  },
  esbuild: {
    legalComments: 'none',
  },
}));
