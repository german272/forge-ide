import * as fs from 'fs';
import { test } from '@playwright/test';
import type { LaunchedApp } from '@forge/perf';
import { annotateNeedsPlugins, annotateScenario } from './stage6/annotate.scenario.js';
import { createFacadePluginsDir, facadeNeedsPlugins, facadeScenario } from './stage6/facade.scenario.js';
import { closeApp, createFixture, GitFixture, launchOnFixture, removeFixture, Stage6Context } from './stage6/fixture.js';
import { localHistoryNeedsPlugins, localHistoryScenario } from './stage6/local-history.scenario.js';
import { logNeedsPlugins, logScenario } from './stage6/log.scenario.js';
import { mergeNeedsPlugins, mergeScenario } from './stage6/merge.scenario.js';
import { rewriteNeedsPlugins, rewriteScenario } from './stage6/rewrite.scenario.js';
import { stashNeedsPlugins, stashScenario } from './stage6/stash.scenario.js';

/**
 * Stage 6 acceptance (docs/spec.md «Этап 6. Git: продвинутое»):
 *  1. Log with the graph, filters and actions;
 *  2. three-pane merge and the conflicts dialog;
 *  3. interactive rebase, cherry-pick, revert, reset;
 *  4. Shelve, Stash, Annotate, File History, Local History;
 *  5. the vscode.git facade for plugins (GitLens).
 * Each scenario (e2e/stage6/*.scenario.ts) gets a fresh fixture repository and its own app launch.
 */

interface Scenario {
    readonly title: string;
    readonly run: (ctx: Stage6Context) => Promise<void>;
    readonly plugins: boolean;
    /** A plugins folder of its own (created before the launch, removed after it). */
    readonly pluginsDir?: () => string;
}

const SCENARIOS: readonly Scenario[] = [
    { title: '1. Log: graph, refs, filters, details, New Tag', run: logScenario, plugins: logNeedsPlugins },
    { title: '2. conflicts dialog and three-pane merge', run: mergeScenario, plugins: mergeNeedsPlugins },
    { title: '3. cherry-pick, revert, reset, interactive rebase, abort', run: rewriteScenario, plugins: rewriteNeedsPlugins },
    { title: '4a. Stash and Shelf', run: stashScenario, plugins: stashNeedsPlugins },
    { title: '4b. Annotate and File History', run: annotateScenario, plugins: annotateNeedsPlugins },
    { title: '4c. Local History', run: localHistoryScenario, plugins: localHistoryNeedsPlugins },
    { title: '5. vscode.git facade: GitLens', run: facadeScenario, plugins: facadeNeedsPlugins, pluginsDir: createFacadePluginsDir }
];

test.describe('stage 6: git advanced', () => {
    for (const scenario of SCENARIOS) {
        test(scenario.title, async () => {
            const fixture: GitFixture = createFixture();
            let launched: LaunchedApp | undefined;
            const pluginsDir = scenario.pluginsDir?.();
            try {
                launched = await launchOnFixture(fixture, { plugins: scenario.plugins, ...(pluginsDir ? { pluginsDir } : {}) });
                await scenario.run({ page: launched.window, fixture, launched });
            } finally {
                await closeApp(launched);
                removeFixture(fixture);
                if (pluginsDir) {
                    // Symlinks only: the plugins themselves stay in plugins/.
                    fs.rmSync(pluginsDir, { recursive: true, force: true });
                }
            }
        });
    }
});
