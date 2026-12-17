import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts', 'lib/**/*.test.ts'],
    exclude: ['dist/**', 'node_modules/**'],
    // Synthesizing bundles the Lambda functions with esbuild.
    testTimeout: 120_000,
    hookTimeout: 240_000,
  },
});
