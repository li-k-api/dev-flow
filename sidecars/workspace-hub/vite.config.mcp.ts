import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

const __dirname = dirname(fileURLToPath(import.meta.url));

function stripDevHeadAssets(): Plugin {
  return {
    name: 'strip-dev-head-assets',
    transformIndexHtml(html) {
      return html.replace(/<link\s+rel="icon"\s+href="\/logo\.svg"[^>]*>\s*/g, '');
    },
  };
}

export default defineConfig({
  root: resolve(__dirname, 'web'),
  plugins: [react(), tailwindcss(), viteSingleFile(), stripDevHeadAssets()],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'web/src'),
    },
  },
  build: {
    outDir: resolve(__dirname, '../../mcp-server/dist'),
    emptyOutDir: true,
    target: 'esnext',
    modulePreload: false,
    sourcemap: false,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
  },
});
