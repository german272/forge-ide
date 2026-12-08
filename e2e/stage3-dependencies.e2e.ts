import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, Page, test } from '@playwright/test';
import { killForge, launchForge, waitForInteractive } from '@forge/perf';

/**
 * Spec «Скрипты проекта в один клик»: a red «Dependencies not installed · Install» in the status bar
 * when node_modules lacks the root package.json's packages; Install runs the package manager in the
 * `install` terminal and the entry disappears; removing node_modules brings it back.
 * The fixture depends on a local `file:` package only, so `npm install` works offline.
 */

const STATUS = '#status-bar-forge-deps';
const ACTION = '#status-bar-forge-deps-install';
const STRIP_ITEM = '#forge-terminal-strip .forge-terminal-strip-item';

function createWorkspace(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-deps-'));
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
        name: 'deps-fixture',
        private: true,
        dependencies: { 'local-lib': 'file:./local-lib' }
    }, undefined, 2));
    fs.writeFileSync(path.join(root, '.npmrc'), 'offline=true\naudit=false\nfund=false\nupdate-notifier=false\n');
    fs.mkdirSync(path.join(root, 'local-lib'));
    fs.writeFileSync(path.join(root, 'local-lib', 'package.json'), JSON.stringify({ name: 'local-lib', version: '1.0.0', main: 'index.js' }));
    fs.writeFileSync(path.join(root, 'local-lib', 'index.js'), 'module.exports = 42;\n');
    return root;
}

/** The theme's error colour as computed by the page (the token may be overridden by the theme). */
async function errorColor(window: Page): Promise<string> {
    return window.evaluate(() => {
        const probe = document.createElement('span');
        probe.style.color = 'var(--forge-error)';
        document.body.appendChild(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
    });
}

test('dependencies indicator: red when missing, Install runs npm and hides it, comes back without node_modules', async () => {
    const workspace = createWorkspace();
    try {
        const launched = await launchForge({ workspace, plugins: false });
        try {
            const { window } = launched;
            await waitForInteractive(window);

            // 1. Red warning with an Install button; the tooltip names the package manager.
            const status = window.locator(STATUS);
            await expect(status).toBeVisible({ timeout: 30_000 });
            await expect(status).toContainText('Dependencies not installed');
            await expect(status).toHaveClass(/forge-deps-missing/);
            expect(await status.evaluate(element => getComputedStyle(element).color)).toBe(await errorColor(window));
            await expect(window.locator(ACTION)).toHaveText('Install');
            await window.locator('#theia-statusBar').screenshot({ path: test.info().outputPath('deps-missing.png') });

            // 2. Install: the spinner, an `install` terminal tab, then nothing once node_modules is complete.
            const stripBefore = await window.locator(STRIP_ITEM).count();
            await window.locator(ACTION).click();
            await expect(window.locator(STRIP_ITEM)).toHaveCount(stripBefore + 1, { timeout: 15_000 });
            await expect(window.locator(STRIP_ITEM).filter({ hasText: 'install' })).toHaveCount(1);
            await expect(status).toHaveCount(0, { timeout: 60_000 });
            await expect(window.locator(ACTION)).toHaveCount(0);
            expect(fs.existsSync(path.join(workspace, 'node_modules', 'local-lib'))).toBe(true);

            // 3. node_modules removed outside the IDE: the backend watcher brings the warning back.
            fs.rmSync(path.join(workspace, 'node_modules'), { recursive: true, force: true });
            await expect(status).toBeVisible({ timeout: 15_000 });
            await expect(window.locator(ACTION)).toHaveText('Install');
        } finally {
            await killForge(launched);
        }
    } finally {
        fs.rmSync(workspace, { recursive: true, force: true });
    }
});
