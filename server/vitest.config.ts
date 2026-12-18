import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        include: ['src/**/*.test.ts'],              // only the source tests, never dist/
        exclude: ['**/node_modules/**', '**/dist/**'],
        fileParallelism: false,                      // tests share one database
        globalSetup: ['src/test/global-setup.ts'],
        testTimeout: 30_000,
        hookTimeout: 20_000,
    },
});