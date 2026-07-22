import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/fixtures/coverage/src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['tests/fixtures/coverage/src/branch.ts'],
      reporter: ['text'],
      reportsDirectory: 'coverage/negative-fixture',
      thresholds: {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
});
