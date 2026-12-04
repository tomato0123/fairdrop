import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['contracts/test/**/*.test.ts', 'poc/**/*.test.ts'],
    exclude: ['node_modules/**', 'vendor/**', 'dist/**'],
  },
});
