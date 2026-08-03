import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/desktop-e2e/**/*.test.ts', 'tests/scenarios/h5player-phase6/run-scenario.test.ts'],
  },
});
