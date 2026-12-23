import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

const apiTarget = process.env.ZONETRADING_API_TARGET ?? 'http://127.0.0.1:3000';
const proxy = {
  '/api/trading-ai/chat': { target: apiTarget, changeOrigin: true, proxyTimeout: 90000 },
  '/api/assistant/chat': { target: apiTarget, changeOrigin: true, proxyTimeout: 98000 },
  '/api/assistant/models': { target: apiTarget, changeOrigin: true, proxyTimeout: 55000 },
  '/api': { target: apiTarget, changeOrigin: true, proxyTimeout: 15000 },
  '/ws': { target: apiTarget.replace(/^http/, 'ws'), ws: true },
};

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      'fancy-canvas': fileURLToPath(
        new URL('./src/features/chart/adapters/canvasBinding.ts', import.meta.url),
      ),
    },
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'react-runtime',
              test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: 'aria',
              test: /node_modules[\\/](?:@react-aria|@react-stately|@internationalized|react-aria(?:-components)?|react-stately)[\\/]/,
              priority: 20,
            },
            { name: 'heroui', test: /node_modules[\\/]@heroui[\\/]/, priority: 10 },
          ],
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy,
  },
  preview: { proxy },
});
