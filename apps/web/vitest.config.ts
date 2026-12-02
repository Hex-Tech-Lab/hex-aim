import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

// Every suite runs against the generic five-student test registry (ADR-006).
export default defineConfig({
  test: {
    setupFiles: [fileURLToPath(new URL('../../tests/fixtures/studentRegistry.setup.ts', import.meta.url))],
  },
});
