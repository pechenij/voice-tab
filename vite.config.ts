import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

export default defineConfig({
  // Относительные пути: сайт будет жить по адресу https://<имя>.github.io/voice-tab/
  base: './',
  plugins: [preact()],
  define: {
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  build: { target: 'safari16', chunkSizeWarningLimit: 2000 },
  server: { host: true },
});
