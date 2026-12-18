import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        fileParallelism: false, // tests share one database
        globalSetup: ['src/test/global-setup.ts'],
        hookTimeout: 20_000,
    },
});