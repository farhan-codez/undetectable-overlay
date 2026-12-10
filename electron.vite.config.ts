import { defineConfig } from 'electron-vite';
import { resolve } from 'path';
import { copyFileSync, mkdirSync } from 'fs';

// Native modules must be externalized — rollup can't bundle them,
// Electron loads them at runtime from node_modules.
const mainExternal = ['robotjs'];

// The overlay window is a standalone, self-contained HTML file that is NOT
// part of the Vite renderer build (that build is the settings site -> dist/web).
// Copy it into dist/renderer so packaged builds have it.
function copyOverlayHtml() {
  return {
    name: 'copy-overlay-html',
    closeBundle() {
      const outDir = resolve(__dirname, 'dist/renderer');
      mkdirSync(outDir, { recursive: true });
      copyFileSync(
        resolve(__dirname, 'src/renderer/index.html'),
        resolve(outDir, 'index.html'),
      );
    },
  };
}

export default defineConfig({
  main: {
    build: {
      outDir: 'dist/main',
      rollupOptions: {
        external: mainExternal,
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
        },
      },
    },
  },
  preload: {
    build: {
      outDir: 'dist/preload',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
        },
      },
    },
  },
  // The "web" folder is the settings site. In dev it is served at:
  //   http://localhost:5173  (open this in your browser)
  // The overlay itself is a standalone static page (src/renderer/index.html)
  // loaded directly by the Electron window — it does NOT use this dev server.
  renderer: {
    root: resolve(__dirname, 'web'),
    plugins: [copyOverlayHtml()],
    server: {
      port: 5173,
      // The Electron API owns 5174. Without this, a stale Vite instance on 5173
      // makes Vite silently take 5174 and starve the API of its port.
      strictPort: true,
      // Proxy API requests to the Electron main process API server
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:5174',
          changeOrigin: true,
          secure: false,
        },
      },
    },
    build: {
      outDir: resolve(__dirname, 'dist/web'),
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'web/index.html'),
        },
      },
    },
  },
});
