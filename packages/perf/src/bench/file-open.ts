import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Page } from '@playwright/test';
import { median } from '@forge/core';
import { killForge, launchForge, waitForInteractive } from './launch.js';

/**
 * Budget «Открытие файла 1 МБ ≤ 150 мс»: double click on a 1 MB TypeScript file in the project tree →
 * the first frame in which the editor shows its first line. Each sample opens a different copy, so no
 * sample reuses a text model loaded by an earlier one.
 */

export const FILE_OPEN_BYTES = 1024 * 1024;
const FILE_OPEN_COPIES = 3;
const MARKER = 'forge-bench-open-marker';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Content of one 1 MB fixture: ordinary TypeScript, the marker on the first line. */
export function fileOpenFixtureContent(copy = 1, bytes = FILE_OPEN_BYTES): string {
    const lines = [`// ${MARKER}-${copy}`];
    let size = lines[0].length + 1;
    for (let i = 0; size < bytes; i++) {
        const line = `export const value${i} = { id: ${i}, name: 'item-${i}', tags: ['alpha', 'beta', 'gamma'] };`;
        lines.push(line);
        size += line.length + 1;
    }
    return lines.join('\n') + '\n';
}

/** A throwaway workspace with a few 1 MB files, created once and reused. */
export function ensureFileOpenFixture(): string {
    const root = path.join(os.tmpdir(), `forge-bench-open-${FILE_OPEN_BYTES}`);
    fs.mkdirSync(root, { recursive: true });
    for (let i = 1; i <= FILE_OPEN_COPIES; i++) {
        const content = fileOpenFixtureContent(i);
        const file = path.join(root, `big-${i}.ts`);
        if (!fs.existsSync(file) || fs.statSync(file).size !== Buffer.byteLength(content)) {
            fs.writeFileSync(file, content);
        }
    }
    return root;
}

/** Double-clicks the tree row of `name` and returns ms from the click to the frame with the marker shown. */
async function openOnce(window: Page, copy: number): Promise<number> {
    const name = `big-${copy}.ts`;
    // Every copy has its own marker: an editor left open by an earlier sample must not count.
    const marker = `${MARKER}-${copy}`;
    const row = window.locator(`#forge-project-tree [role=treeitem][data-path="${name}"]`);
    await row.waitFor({ timeout: 30_000 });
    await window.evaluate(marker => {
        const state = window as unknown as { __forgeOpen?: { start?: number; end?: number } };
        state.__forgeOpen = {};
        const onDblClick = (event: MouseEvent) => {
            state.__forgeOpen = { start: event.timeStamp };
            document.removeEventListener('dblclick', onDblClick, true);
            const check = () => {
                const shown = Array.from(document.querySelectorAll('.monaco-editor .view-line'))
                    .some(line => (line.textContent ?? '').includes(marker));
                if (shown) {
                    // The frame that paints the editor.
                    requestAnimationFrame(() => {
                        if (state.__forgeOpen) {
                            state.__forgeOpen.end = performance.now();
                        }
                    });
                } else {
                    requestAnimationFrame(check);
                }
            };
            requestAnimationFrame(check);
        };
        document.addEventListener('dblclick', onDblClick, true);
    }, marker);
    await row.dblclick();
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
        const result = await window.evaluate(() => (window as unknown as { __forgeOpen?: { start?: number; end?: number } }).__forgeOpen);
        if (result?.start !== undefined && result.end !== undefined) {
            return result.end - result.start;
        }
        await sleep(25);
    }
    throw new Error(`${name} did not show in the editor within 30 s`);
}

/** Median of opening each 1 MB copy once, in a dedicated fixture workspace. */
export async function benchFileOpen1Mb(): Promise<number> {
    const launched = await launchForge({ workspace: ensureFileOpenFixture(), plugins: false });
    try {
        const { window } = launched;
        await waitForInteractive(window);
        await sleep(1_000);
        const samples: number[] = [];
        for (let i = 1; i <= FILE_OPEN_COPIES; i++) {
            samples.push(await openOnce(window, i));
            await sleep(300);
        }
        console.log(`  file open 1 MB samples: ${samples.map(sample => sample.toFixed(1)).join(' / ')} ms`);
        return median(samples);
    } finally {
        await killForge(launched);
    }
}
