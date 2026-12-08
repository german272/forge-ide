import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, Page, test } from '@playwright/test';
import { killForge, launchForge, waitForInteractive } from '@forge/perf';

const BIG_FILES = 10_000;
const EXPAND_MEASURE = 'forge:tree-expand';
const TREE = '#forge-project-tree';
const ROWS = `${TREE} [role=treeitem]`;

const row = (window: Page, relativePath: string) => window.locator(`${TREE} [role=treeitem][data-path="${relativePath}"]`);

/** A throwaway workspace: a few folders, a compactable chain and a folder with 10 000 files. */
function createWorkspace(trashName: string): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-tree-'));
    fs.mkdirSync(path.join(root, 'src', 'app'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'index.ts'), 'export {};\n');
    fs.writeFileSync(path.join(root, 'src', 'app', 'main.ts'), 'export const main = 1;\n');
    fs.mkdirSync(path.join(root, 'chain', 'a', 'b'), { recursive: true });
    fs.writeFileSync(path.join(root, 'chain', 'a', 'b', 'c.ts'), '');
    fs.writeFileSync(path.join(root, 'README.md'), '# fixture\n');
    fs.writeFileSync(path.join(root, trashName), 'delete me\n');
    const big = path.join(root, 'big');
    fs.mkdirSync(big);
    for (let i = 0; i < BIG_FILES; i++) {
        fs.writeFileSync(path.join(big, `file-${String(i).padStart(5, '0')}.ts`), '');
    }
    return root;
}

async function expandMeasures(window: Page): Promise<number[]> {
    return window.evaluate(name => performance.getEntriesByName(name, 'measure').map(entry => entry.duration), EXPAND_MEASURE);
}

async function waitForNewMeasure(window: Page, previous: number): Promise<number> {
    await expect.poll(async () => (await expandMeasures(window)).length, { timeout: 30_000 }).toBeGreaterThan(previous);
    const all = await expandMeasures(window);
    return all[all.length - 1];
}

test('stage 2 tree: workspace, expand/collapse, compact folders, speed search, 10 000 files, delete to trash', async () => {
    const trashName = `forge-e2e-trash-${Date.now()}.txt`;
    const workspace = createWorkspace(trashName);
    const launched = await launchForge({ workspace, plugins: false });
    try {
        const { window } = launched;
        await waitForInteractive(window);

        // The Project tool window is our tree; the stock Explorer is gone.
        await expect(window.locator(TREE)).toBeVisible({ timeout: 30_000 });
        await expect(window.locator('#forge-stripe-button-project')).toHaveAttribute('aria-pressed', 'true');
        await expect(window.locator('#explorer-view-container')).toHaveCount(0);
        await expect(window.locator('.theia-Files')).toHaveCount(0);
        await expect(row(window, 'src')).toBeVisible();
        await expect(row(window, 'big')).toBeVisible();
        await expect(row(window, 'README.md')).toBeVisible();
        // WebStorm order: folders first; the chain of single-child folders is compacted before it is opened.
        const topLevel = () => window.locator(ROWS).evaluateAll(rows => rows
            .map(element => ({ path: element.getAttribute('data-path') ?? '', top: element.getBoundingClientRect().top }))
            .sort((a, b) => a.top - b.top).map(entry => entry.path));
        await expect.poll(topLevel, { timeout: 10_000 }).toEqual(['big', 'chain/a/b', 'src', trashName, 'README.md']);
        await expect(row(window, 'chain/a/b')).toContainText('chain/a/b');

        // Expand and collapse with a click.
        await row(window, 'src').click();
        await expect(row(window, 'src')).toHaveAttribute('aria-expanded', 'true');
        await expect(row(window, 'src/index.ts')).toBeVisible();
        await expect(row(window, 'src/app')).toBeVisible();
        await row(window, 'src').click();
        await expect(row(window, 'src')).toHaveAttribute('aria-expanded', 'false');
        await expect(row(window, 'src/index.ts')).toHaveCount(0);

        // Compact middle packages: chain/a/b is one row, expanding it shows c.ts one level below.
        await row(window, 'chain/a/b').click();
        await expect(row(window, 'chain/a/b')).toHaveAttribute('aria-expanded', 'true');
        await expect(row(window, 'chain/a/b/c.ts')).toHaveAttribute('aria-level', '2');

        // Keyboard: Left collapses the focused folder row.
        await window.keyboard.press('ArrowLeft');
        await expect(row(window, 'chain/a/b')).toHaveAttribute('aria-expanded', 'false');

        // Speed search: typing in the focused tree selects and highlights the match, Esc clears.
        await window.keyboard.type('readme');
        await expect(window.locator(`${TREE} .forge-tree-speed-search`)).toHaveText('readme');
        await expect(row(window, 'README.md')).toHaveAttribute('aria-selected', 'true');
        await expect(row(window, 'README.md').locator('mark.forge-tree-match')).toHaveText('README');
        await window.keyboard.press('Escape');
        await expect(window.locator(`${TREE} .forge-tree-speed-search`)).toBeHidden();
        await expect(window.locator(`${TREE} mark.forge-tree-match`)).toHaveCount(0);

        // 10 000 files: expands in budget, the DOM keeps only the visible rows.
        const durations: number[] = [];
        for (let attempt = 0; attempt < 3; attempt++) {
            const before = (await expandMeasures(window)).length;
            await row(window, 'big').click();
            await expect(row(window, 'big')).toHaveAttribute('aria-expanded', 'true');
            durations.push(await waitForNewMeasure(window, before));
            await expect(row(window, 'big/file-00000.ts')).toBeVisible();
            const rendered = await window.locator(ROWS).count();
            expect(rendered).toBeLessThan(200);
            if (attempt === 0) {
                // Scroll to the end: still a bounded number of rows, the last file is there.
                await window.locator(`${TREE} .forge-tree-scroller`).evaluate(element => { element.scrollTop = element.scrollHeight; });
                await expect(row(window, 'big/file-09999.ts')).toBeVisible();
                expect(await window.locator(ROWS).count()).toBeLessThan(200);
                await window.locator(`${TREE} .forge-tree-scroller`).evaluate(element => { element.scrollTop = 0; });
            }
            await row(window, 'big').click();
            await expect(row(window, 'big')).toHaveAttribute('aria-expanded', 'false');
        }
        const latest = durations[durations.length - 1];
        console.log(`forge:tree-expand of ${BIG_FILES} files: cold ${durations[0].toFixed(1)} ms, then ${durations.slice(1).map(d => d.toFixed(1)).join(' ms, ')} ms`);
        expect(latest).toBeLessThanOrEqual(100);

        // Delete moves the file to the OS trash (after Theia's confirmation dialog).
        const trashed = path.join(workspace, trashName);
        await row(window, trashName).click();
        await window.keyboard.press('Delete');
        const confirm = window.locator('.dialogOverlay .theia-button.main');
        await expect(confirm).toBeVisible({ timeout: 10_000 });
        await confirm.click();
        await expect.poll(() => fs.existsSync(trashed), { timeout: 15_000 }).toBe(false);
        await expect(row(window, trashName)).toHaveCount(0);
        if (process.platform === 'darwin') {
            try {
                const inTrash = fs.readdirSync(path.join(os.homedir(), '.Trash')).some(name => name.startsWith(trashName.replace(/\.txt$/, '')));
                console.log(`${trashName} in ~/.Trash: ${inTrash}`);
                expect(inTrash).toBe(true);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EPERM') {
                    throw error;
                }
                console.log('~/.Trash is not readable from the test process (macOS privacy); checked the removal only');
            }
        }
    } finally {
        await killForge(launched);
        fs.rmSync(workspace, { recursive: true, force: true });
    }
});
