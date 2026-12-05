import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    testTimeout: 15000,
    include: [
      'contracts/test/**/*.test.ts',
      'contracts/archive/**/*.test.ts',
      'poc/**/*.test.ts',
      'packages/*/test/**/*.test.ts',
      'apps/*/test/**/*.test.ts',
    ],
    exclude: ['node_modules/**', 'vendor/**', 'dist/**'],
  },
});
