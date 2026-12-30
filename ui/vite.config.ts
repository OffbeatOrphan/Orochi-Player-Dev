import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 5173, strictPort: true },
  build: { outDir: 'dist', emptyOutDir: true },
  // `calls.test-d.ts` holds types only: the compiler tests it.
  test: { environment: 'jsdom', typecheck: { enabled: true, tsconfig: '../tsconfig.json' } },
});
