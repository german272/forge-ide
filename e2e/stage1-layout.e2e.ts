import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, test } from '@playwright/test';
import { killForge, launchForge, REPO_ROOT, waitForInteractive } from '@forge/perf';

test('stage 1 layout: stripes, title bar, Project tool window toggle', async () => {
    const launched = await launchForge({ workspace: REPO_ROOT, plugins: false });
    try {
        const { window } = launched;
        await waitForInteractive(window);

        // WebStorm stripes at both window edges; Theia's activity bars are hidden.
        await expect(window.locator('#forge-stripe-left')).toBeVisible();
        await expect(window.locator('#forge-stripe-right')).toBeVisible();
        await expect(window.locator('.theia-app-sidebar-container:visible')).toHaveCount(0);
        await expect(window.locator('#forge-stripe-left .forge-stripe-group-top #forge-stripe-button-project')).toBeVisible();
        await expect(window.locator('#forge-stripe-left .forge-stripe-group-bottom #forge-stripe-button-terminal')).toBeVisible();

        // Title bar with one project tab named after the workspace folder (no branch in the tab).
        const tab = window.locator('#forge-title-bar .forge-project-tab');
        await expect(tab).toHaveCount(1);
        await expect(tab.locator('.forge-project-name')).toHaveText(path.basename(REPO_ROOT));
        // A letter avatar on the project colour, not a dot that looks like the "uncommitted changes" one.
        await expect(tab.locator('.forge-project-avatar')).toHaveText(/^[A-Z0-9]{1,2}$/);

        // A fresh profile opens Project; the stripe button hides and shows it again.
        const project = window.locator('#forge-stripe-button-project');
        const tree = window.locator('#forge-project-tree');
        await expect(tree).toBeVisible({ timeout: 30_000 });
        await expect(project).toHaveAttribute('aria-pressed', 'true');
        await project.click();
        await expect(tree).toBeHidden();
        await expect(project).toHaveAttribute('aria-pressed', 'false');
        await project.click();
        await expect(tree).toBeVisible();
        await expect(project).toHaveAttribute('aria-pressed', 'true');
    } finally {
        await killForge(launched);
    }
});

test('stage 1 layout: tool window hotkey, move between sides, state survives a restart', async () => {
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-profile-'));
    const project = '#forge-stripe-button-project';
    const structure = '#forge-stripe-button-structure';
    try {
        let launched = await launchForge({ workspace: REPO_ROOT, plugins: false, profileDir });
        try {
            const { window } = launched;
            await waitForInteractive(window);
            const tree = window.locator('#forge-project-tree');
            await expect(tree).toBeVisible({ timeout: 30_000 });

            // Project: Cmd+1 on macOS / Alt+1 elsewhere. With the tree focused the hotkey hides it.
            const hotkey = process.platform === 'darwin' ? 'Meta+1' : 'Alt+1';
            await tree.click();
            await window.keyboard.press(hotkey);
            await expect(tree).toBeHidden();
            await window.keyboard.press(hotkey);
            await expect(tree).toBeVisible();

            // Drag Structure from the left stripe onto the right one. Playwright's mouse-driven
            // drag does not reach Electron's HTML5 drag-and-drop, so dispatch the DOM drag events.
            await window.evaluate(([source, target]) => {
                const button = document.querySelector<HTMLElement>(source)!;
                const group = document.querySelector<HTMLElement>(target)!;
                const rect = group.getBoundingClientRect();
                const at = { clientX: rect.left + rect.width / 2, clientY: rect.top + 20 };
                const dataTransfer = new DataTransfer();
                const fire = (el: HTMLElement, type: string): void => {
                    el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, ...at }));
                };
                fire(button, 'dragstart');
                fire(group, 'dragenter');
                fire(group, 'dragover');
                fire(group, 'drop');
                fire(button, 'dragend');
            }, [structure, '#forge-stripe-right .forge-stripe-group-top']);
            await expect(window.locator(`#forge-stripe-right ${structure}`)).toBeVisible();
            await expect(window.locator(`#forge-stripe-left ${structure}`)).toHaveCount(0);
        } finally {
            // A graceful quit lets Theia store the shell layout; then clean up leftovers.
            const app = launched.app;
            const closed = app.waitForEvent('close', { timeout: 20_000 }).catch(() => undefined);
            await app.evaluate(({ app: electronApp }) => electronApp.quit()).catch(() => undefined);
            await closed;
            await killForge(launched);
        }

        launched = await launchForge({ workspace: REPO_ROOT, plugins: false, profileDir });
        try {
            const { window } = launched;
            await waitForInteractive(window);
            await expect(window.locator(`#forge-stripe-right ${structure}`)).toBeVisible({ timeout: 30_000 });
            await expect(window.locator(`#forge-stripe-left ${project}`)).toBeVisible();
        } finally {
            await killForge(launched);
        }
    } finally {
        fs.rmSync(profileDir, { recursive: true, force: true });
    }
});
