import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  base: './',
  publicDir: false,
  define: { __APP_VERSION__: JSON.stringify({ version: 'Truck lab', sha: 'experiment' }) },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['replicad-opencascadejs'] },
  build: {
    outDir: 'dist-truck',
    chunkSizeWarningLimit: 5000,
    rollupOptions: { input: fileURLToPath(new URL('../../truck.html', import.meta.url)) },
  },
});
