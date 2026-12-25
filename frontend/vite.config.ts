import { defineConfig } from 'vite';

const proxyTarget = process.env.VITE_PROXY_TARGET ?? 'http://127.0.0.1:8000';

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': { target: proxyTarget, changeOrigin: false },
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    proxy: {
      '/api': { target: proxyTarget, changeOrigin: false },
    },
  },
  build: {
    rollupOptions: {
      output: {
        // Keep vendor code out of the application chunk. Mini-app surfaces are
        // already lazy-loaded by `apps/registry.ts`, so every chunk stays below
        // the 500 kB warning threshold and initial load ships the shell only.
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('/ajv/') || id.includes('\\ajv\\')) return 'ajv';
          if (
            id.includes('/react/') ||
            id.includes('/react-dom/') ||
            id.includes('/scheduler/')
          ) {
            return 'react';
          }
          return 'vendor';
        },
      },
    },
  },
});
