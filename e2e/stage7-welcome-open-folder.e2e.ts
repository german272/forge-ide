import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, test } from '@playwright/test';
import { killForge, launchForge, openProject, projectPage, projectsSnapshot, waitForInteractive } from '@forge/perf';

/**
 * Regression (2026-12-08, packaged 0.1.0): Open Folder in the welcome tab (no workspace) renamed the tab but the
 * view stayed on «No folder is open». The welcome view is `index.html?…#!empty`, the folder `index.html?…#/path`:
 * loading it is a same-document navigation, so the page was never reloaded with the workspace.
 */
test('Open Folder in the welcome tab turns it into the project and shows its files', async () => {
    test.setTimeout(180_000);
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-welcome-')));
    fs.writeFileSync(path.join(root, 'package.json'), '{ "name": "welcome-open", "private": true }\n');
    fs.writeFileSync(path.join(root, 'welcome-marker.ts'), 'export const marker = 1;\n');
    // No workspace and no stored session: the app starts with the welcome tab.
    const launched = await launchForge({ plugins: false });
    try {
        const { app } = launched;
        const before = await projectsSnapshot(app);
        expect(before.projects).toHaveLength(1);
        const welcome = before.projects[0];
        expect(welcome.root).toBe('');
        const welcomePage = await projectPage(app, welcome.id);
        await waitForInteractive(welcomePage);

        const id = await openProject(app, root);
        // The welcome tab itself became the project.
        expect(id).toBe(welcome.id);
        // The view reloads with the folder: a page.evaluate that meets the navigation is retried.
        const hashOf = async (): Promise<string> => {
            try {
                return await (await projectPage(app, id)).evaluate(() => location.hash);
            } catch {
                return '';
            }
        };
        await expect.poll(hashOf, { timeout: 30_000 }).toBe(`#${encodeURI(root)}`);
        const page = await projectPage(app, id);
        await waitForInteractive(page);
        await expect(page.locator(`#forge-project-tree [role=treeitem][data-path="welcome-marker.ts"]`)).toBeVisible({ timeout: 30_000 });
        await expect(page.getByText('No folder is open')).toHaveCount(0);
    } finally {
        await killForge(launched);
        fs.rmSync(root, { recursive: true, force: true });
    }
});
