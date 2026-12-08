import { defineConfig } from '@playwright/test';

export default defineConfig({
    testDir: '.',
    testMatch: '**/*.e2e.ts',
    // Stage 7: the plugin smoke test (network, ~300 MB first run) and the packaged-app tests (need
    // `yarn package:mac`) run only through `yarn smoke:plugins`, `yarn e2e:packaged` and `yarn ci`.
    testIgnore: process.env.FORGE_E2E_SUITE === 'smoke' ? ['packaged/**'] : process.env.FORGE_E2E_SUITE === 'packaged' ? ['smoke/**'] : ['smoke/**', 'packaged/**'],
    timeout: 240_000,
    workers: 1,
    reporter: [['list']]
});
