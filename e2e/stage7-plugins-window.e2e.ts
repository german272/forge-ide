import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, Locator, Page, test } from '@playwright/test';
import { killForge, LaunchedApp, launchForge, waitForInteractive } from '@forge/perf';
import { buildFixtureVsix, FIXTURE_COMMAND_LABEL, FIXTURE_COMMAND_MESSAGE, FIXTURE_PLUGIN_ID, FixtureVsix } from './fixtures/stage7/vsix.js';

/**
 * Stage 7 «Окно Plugins» (docs/stage7-design.md): the window from the palette, built-ins in Installed,
 * a `.vsix` installed by `forge.plugins.installVsix` without network (its command works), global disable /
 * enable, «Disable for This Project» when the runtime half is bound, «Install Anyway» for a plugin that needs
 * a newer VS Code API, uninstall, the «Not available in Forge» card, recommendations of
 * `.vscode/extensions.json`, About and the «Plugins» button of Settings. `@openvsx`: Marketplace search (network).
 *
 * Commands with arguments go through `window.__forgePluginsTest.executeCommand` (browser/window/plugins-test-hook.ts).
 */

interface InstallResult {
    readonly status: string;
    readonly id: string;
    readonly version: string;
    readonly loaded: boolean;
    readonly notLoadedReason?: string;
    readonly compatible: boolean;
}

type HookWindow = Window & { __forgePluginsTest?: { executeCommand(id: string, ...args: unknown[]): Promise<unknown> } };

async function execute<T>(page: Page, id: string, ...args: unknown[]): Promise<T> {
    await page.waitForFunction(() => !!(window as HookWindow).__forgePluginsTest, undefined, { timeout: 60_000 });
    return page.evaluate(([commandId, commandArgs]) => (window as HookWindow).__forgePluginsTest!.executeCommand(commandId, ...commandArgs),
        [id, args] as const) as Promise<T>;
}

async function openPalette(page: Page): Promise<Locator> {
    const palette = page.locator('.quick-input-widget');
    await expect(async () => {
        await page.keyboard.press('F1');
        await expect(palette).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    return palette;
}

/** Runs a palette command by its label. */
async function runCommand(page: Page, label: string): Promise<void> {
    await openPalette(page);
    await page.keyboard.type(label, { delay: 10 });
    await page.locator('.quick-input-list .monaco-list-row', { hasText: label }).first().click();
}

/** Runs a palette command that asks with a quick pick and picks the item with `itemText`. */
async function runCommandAndPick(page: Page, label: string, itemText: string): Promise<void> {
    await runCommand(page, label);
    // The quick pick opens after the plugins chunk loaded: type only into it.
    const input = page.locator('.quick-input-widget input[placeholder^="Select a plugin"]');
    await expect(input).toBeVisible({ timeout: 30_000 });
    const row = page.locator('.quick-input-list .monaco-list-row', { hasText: itemText }).first();
    await input.pressSequentially(itemText, { delay: 10 });
    await row.click({ timeout: 30_000 });
    await expect(page.locator('.quick-input-widget')).toBeHidden();
}

/** A visible notification (toast); Theia keeps a hidden copy in the notification center. */
function notification(page: Page, text: string): Locator {
    return page.locator('.theia-notification-list-item', { hasText: text }).filter({ visible: true }).first();
}

function pluginsWindow(page: Page): Locator {
    return page.locator('.forge-plugins-window');
}

async function search(page: Page, text: string): Promise<void> {
    await pluginsWindow(page).locator('[data-role="search"]').fill(text);
}

async function showTab(page: Page, tab: 'installed' | 'marketplace'): Promise<void> {
    await pluginsWindow(page).locator(`[data-tab-button="${tab}"]`).click();
    await expect(pluginsWindow(page)).toHaveAttribute('data-tab', tab);
}

function row(page: Page, id: string): Locator {
    return pluginsWindow(page).locator(`.forge-plugins-row[data-plugin-id="${id}"]`);
}

function details(page: Page): Locator {
    return pluginsWindow(page).locator('.forge-plugins-details');
}

/** Selects an installed plugin and returns the details pane once it shows it. */
async function selectInstalled(page: Page, id: string): Promise<Locator> {
    await showTab(page, 'installed');
    await search(page, id);
    await row(page, id).click();
    await expect(details(page)).toHaveAttribute('data-plugin-id', id);
    return details(page);
}

function createWorkspace(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-plugins-window-'));
    fs.mkdirSync(path.join(root, '.vscode'));
    fs.writeFileSync(path.join(root, '.vscode', 'extensions.json'), `{
    // JSONC like VS Code writes it
    "recommendations": ["${FIXTURE_PLUGIN_ID}", "ms-python.vscode-pylance", "acme.unwanted",],
    "unwantedRecommendations": ["acme.unwanted"]
}
`);
    fs.writeFileSync(path.join(root, 'README.md'), '# Plugins window fixture\n');
    return root;
}

test.describe('stage 7: Plugins window', () => {
    let workspace: string;
    let vsixDir: string;
    let fixture: FixtureVsix;
    let future: FixtureVsix;
    let launched: LaunchedApp | undefined;

    test.beforeAll(() => {
        workspace = createWorkspace();
        vsixDir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-plugins-vsix-'));
        fixture = buildFixtureVsix({ outDir: vsixDir });
        future = buildFixtureVsix({ outDir: vsixDir, name: 'hello-future', displayName: 'Forge Future Fixture', engine: '^99.0.0' });
    });

    test.afterEach(async () => {
        if (launched) {
            await killForge(launched);
            launched = undefined;
        }
    });

    test.afterAll(() => {
        fs.rmSync(workspace, { recursive: true, force: true });
        fs.rmSync(vsixDir, { recursive: true, force: true });
    });

    test('window, vsix install, enable / disable, compatibility, uninstall, recommendations, About', async () => {
        test.setTimeout(300_000);
        launched = await launchForge({ workspace, plugins: true });
        const page = launched.window;
        await waitForInteractive(page);

        // Recommendations of .vscode/extensions.json: the missing fixture (Pylance is unsupported, acme.unwanted unwanted).
        const toast = notification(page, 'This project recommends 1 plugin');
        await expect(toast).toBeVisible({ timeout: 60_000 });
        await expect(toast).toContainText(FIXTURE_PLUGIN_ID);
        await toast.locator('.theia-button', { hasText: 'Show Recommendations' }).click();
        await expect(pluginsWindow(page)).toBeVisible({ timeout: 30_000 });
        await expect(pluginsWindow(page).locator('[data-role="search"]')).toHaveValue('@recommended');
        await expect(row(page, FIXTURE_PLUGIN_ID)).toHaveAttribute('data-group', 'recommended');
        await expect(row(page, 'acme.unwanted')).toHaveCount(0);
        await page.locator('#theia-main-content-panel .lm-TabBar-tab', { hasText: 'Plugins' }).locator('.lm-TabBar-tabCloseIcon').first().click({ force: true });
        await expect(pluginsWindow(page)).toHaveCount(0);

        // The window from the palette; Installed lists the built-ins.
        await runCommand(page, 'Plugins…');
        await expect(pluginsWindow(page)).toBeVisible({ timeout: 30_000 });
        await showTab(page, 'installed');
        await search(page, 'typescript');
        const typescript = row(page, 'vscode.typescript-language-features');
        await expect(typescript).toHaveAttribute('data-group', 'enabled');
        await expect(typescript.locator('[data-badge="built-in"]')).toBeVisible();

        // .vsix through the command (no network): resolves once the plugin runs in this project view.
        const installed = await execute<InstallResult>(page, 'forge.plugins.installVsix', fixture.path);
        expect(installed).toMatchObject({ status: 'installed', id: FIXTURE_PLUGIN_ID, version: '1.0.0', loaded: true, compatible: true });
        const card = await selectInstalled(page, FIXTURE_PLUGIN_ID);
        await expect(row(page, FIXTURE_PLUGIN_ID)).toHaveAttribute('data-group', 'enabled');
        await expect(card).toHaveAttribute('data-loaded', 'true');
        await expect(card.locator('.forge-plugins-readme')).toContainText('README of the fixture plugin', { timeout: 30_000 });
        // Installing the same id and version again replaces it (VS Code's reinstall): from the palette command and
        // through `workbench.extensions.installExtension`, as plugins with platform packages do (CodeLLDB).
        const again = await execute<InstallResult>(page, 'forge.plugins.installVsix', fixture.path);
        expect(again).toMatchObject({ status: 'reinstalled', loaded: true });
        await execute<unknown>(page, 'workbench.extensions.installExtension',
            { scheme: 'file', authority: '', path: fixture.path, query: '', fragment: '' });

        // Its command works.
        await runCommand(page, FIXTURE_COMMAND_LABEL);
        await expect(notification(page, FIXTURE_COMMAND_MESSAGE)).toBeVisible({ timeout: 60_000 });

        // Disable globally from the palette, enable from the card.
        await runCommandAndPick(page, 'Disable Plugin…', 'Forge Hello Fixture');
        await expect(row(page, FIXTURE_PLUGIN_ID)).toHaveAttribute('data-group', 'disabled', { timeout: 30_000 });
        await expect(pluginsWindow(page).locator('.forge-plugins-reload-banner')).toBeVisible();
        await row(page, FIXTURE_PLUGIN_ID).click();
        await details(page).locator('[data-action="enable"]').click();
        await expect(row(page, FIXTURE_PLUGIN_ID)).toHaveAttribute('data-group', 'enabled', { timeout: 30_000 });

        // Per project, when the runtime half binds PluginProjectEnablement.
        const disableForProject = details(page).locator('[data-action="disable-project"]');
        if (await disableForProject.count() > 0) {
            await disableForProject.click();
            await expect(row(page, FIXTURE_PLUGIN_ID)).toHaveAttribute('data-group', 'disabledForProject', { timeout: 30_000 });
            await expect(details(page)).toHaveAttribute('data-state', 'disabledForProject');
            await details(page).locator('[data-action="enable-project"]').click();
            await expect(row(page, FIXTURE_PLUGIN_ID)).toHaveAttribute('data-group', 'enabled', { timeout: 30_000 });
        } else {
            test.info().annotations.push({ type: 'note', description: 'PluginProjectEnablement is not bound: per-project actions skipped' });
        }

        // A plugin that needs a newer VS Code API: «Install Anyway», then the Incompatible badge.
        const pending = execute<InstallResult>(page, 'forge.plugins.installVsix', { path: future.path, interactive: true });
        const dialog = page.locator('.dialogOverlay', { hasText: 'requires VS Code API 99.0.0' });
        await expect(dialog).toBeVisible({ timeout: 30_000 });
        await dialog.locator('button', { hasText: 'Install Anyway' }).click();
        expect(await pending).toMatchObject({ status: 'installed', id: future.id, compatible: false });
        await selectInstalled(page, future.id);
        await expect(row(page, future.id).locator('[data-badge="incompatible"]')).toBeVisible();
        await expect(details(page).locator('.forge-plugins-compat-note')).toContainText('99.0.0');

        // Uninstall from the palette: no longer installed, back in Recommended (the project's extensions.json lists it).
        await runCommandAndPick(page, 'Uninstall Plugin…', 'Forge Hello Fixture');
        await search(page, FIXTURE_PLUGIN_ID);
        await expect(row(page, FIXTURE_PLUGIN_ID)).toHaveAttribute('data-group', 'recommended', { timeout: 30_000 });
        await search(page, '@user');
        await expect(row(page, FIXTURE_PLUGIN_ID)).toHaveCount(0);
        await expect(row(page, future.id)).toBeVisible();

        // Proprietary Microsoft extension: the «Not available in Forge» card with the open alternative.
        await showTab(page, 'marketplace');
        await search(page, 'Pylance');
        const unsupported = pluginsWindow(page).locator('.forge-plugins-row[data-unsupported-id="ms-python.vscode-pylance"]');
        await expect(unsupported).toBeVisible({ timeout: 10_000 });
        await unsupported.click();
        const unsupportedCard = details(page).locator('.forge-plugins-unsupported');
        await expect(unsupportedCard).toContainText('Not available in Forge');
        await expect(unsupportedCard.locator('.forge-plugins-alternative[data-alternative-id="detachhead.basedpyright"]')).toBeVisible();

        // About: Forge, Theia, Electron and VS Code API versions.
        await execute(page, 'core.about');
        const about = page.locator('.theia-aboutDialog');
        await expect(about.locator('[data-about="vscodeApi"]')).toContainText(/VS Code API: \d+\.\d+\.\d+/, { timeout: 30_000 });
        await expect(about.locator('[data-about="theia"]')).toContainText('Eclipse Theia: 1.77');
        await expect(about.locator('[data-about="electron"]')).toContainText(/Electron: \d+/);
        await expect(about.locator('[data-about="forge"]')).toContainText('Forge IDE:');
        await page.locator('.dialogOverlay', { has: about }).locator('.dialogControl button.main').click();
        await expect(about).toBeHidden();

        // Settings: the «Plugins» button on its tab toolbar opens the window.
        await runCommand(page, 'Open Settings (UI)');
        const pluginsButton = page.locator('[id="forge.plugins.open.settingsToolbar"]');
        await expect(pluginsButton).toBeVisible({ timeout: 30_000 });
        await pluginsButton.click();
        await expect(pluginsWindow(page)).toBeVisible();
        await expect(page.locator('#theia-main-content-panel .lm-TabBar-tab.lm-mod-current', { hasText: 'Plugins' }).first()).toBeVisible();
    });

    test('Marketplace searches Open VSX @openvsx', async () => {
        test.setTimeout(180_000);
        launched = await launchForge({ workspace, plugins: false });
        const page = launched.window;
        await waitForInteractive(page);
        await execute(page, 'forge.plugins.open', { tab: 'marketplace', query: 'eslint' });
        const eslint = row(page, 'dbaeumer.vscode-eslint');
        await expect(eslint).toBeVisible({ timeout: 60_000 });
        await eslint.click();
        await expect(details(page).locator('[data-action="install"]')).toBeVisible();
        await expect(details(page).locator('.forge-plugins-readme-body')).toBeVisible({ timeout: 60_000 });
    });
});
