import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 5173, strictPort: true },
  build: { outDir: 'dist', emptyOutDir: true },
  test: {
    environment: 'jsdom',
    setupFiles: 'src/patience.ts',
    testTimeout: 30_000,
    // `calls.test-d.ts` holds types only: the compiler tests it.
    typecheck: { enabled: true, tsconfig: '../tsconfig.json' },
  },
});
