import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rawPort = process.env.DEVFLOW_PORT?.trim();
const parsedPort = rawPort ? Number(rawPort) : 8765;
const sidecarPort =
  Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 8765;

/** Local development server (`npm run dev`) configuration with `/api` proxy. */
export default defineConfig({
  root: resolve(__dirname, 'web'),
  base: '/',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'web/src'),
    },
  },
  server: {
    proxy: {
      '/api': `http://127.0.0.1:${sidecarPort}`,
    },
  },
});
