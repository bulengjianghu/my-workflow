import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/capability/**/*.test.ts'],
    fileParallelism: false,
    hookTimeout: 120_000,
    testTimeout: 120_000,
  },
});
