import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const api = process.env.API_URL ?? 'http://localhost:8080';

export default defineConfig({
  root: resolve(import.meta.dirname, 'web'),
  plugins: [react()],
  build: {
    outDir: resolve(import.meta.dirname, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        home: resolve(import.meta.dirname, 'web/index.html'),
        display: resolve(import.meta.dirname, 'web/display/index.html'),
        admin: resolve(import.meta.dirname, 'web/admin/index.html'),
        play: resolve(import.meta.dirname, 'web/play/index.html'),
        night: resolve(import.meta.dirname, 'web/night/index.html'),
        jukebox: resolve(import.meta.dirname, 'web/jukebox/index.html'),
        jukeboxPick: resolve(import.meta.dirname, 'web/jukebox/pick/index.html'),
        jukeboxAdmin: resolve(import.meta.dirname, 'web/jukebox/admin/index.html'),
        nightAdmin: resolve(import.meta.dirname, 'web/night/admin/index.html'),
      },
    },
  },
  server: {
    port: 5173,
    proxy: { '/api': { target: api, changeOrigin: true }, '/media': api },
  },
});
