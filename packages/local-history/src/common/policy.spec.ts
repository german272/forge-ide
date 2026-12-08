import * as assert from 'assert';
import { KeyedMutex, mapLimit } from './async-util.js';
import { selectRetained } from './retention.js';
import { formatRevisionTime, moveSelection, revisionIdOfQuery, revisionQuery } from './revision-format.js';
import { isIgnoredPath, LocalHistoryLimits, looksBinary, withinSizeLimit } from './snapshot-policy.js';

const DAY = 24 * 60 * 60 * 1000;

describe('local history policy', () => {

    describe('retention', () => {

        const sizes: Record<string, number> = { a: 100, b: 200, c: 300 };
        const blobBytes = (blob: string): number => sizes[blob] ?? 0;

        it('drops entries older than the age limit', () => {
            const now = 10 * DAY;
            const result = selectRetained([
                { time: now - 8 * DAY, blob: 'a' },
                { time: now - 7 * DAY, blob: 'b' },
                { time: now - DAY, blob: 'c' },
                { time: now - 9 * DAY }
            ], { now, maxAgeMs: 7 * DAY, maxTotalBytes: 10_000, blobBytes });
            assert.deepStrictEqual([...result.kept].sort(), [1, 2]);
            assert.deepStrictEqual([...result.liveBlobs].sort(), ['b', 'c']);
            assert.strictEqual(result.totalBytes, 500);
        });

        it('drops the oldest entries above the size limit, counting shared blobs once', () => {
            const entries = [
                { time: 4, blob: 'c' },
                { time: 1, blob: 'a' },
                { time: 2, blob: 'b' },
                { time: 3, blob: 'a' },
                { time: 5 }
            ];
            const options = { now: 10, maxAgeMs: 100, blobBytes };
            // All: a + b + c = 600.
            assert.strictEqual(selectRetained(entries, { ...options, maxTotalBytes: 600 }).kept.size, 5);
            // Dropping t=1 frees nothing (a is still used by t=3); dropping t=2 frees b: 400.
            const result = selectRetained(entries, { ...options, maxTotalBytes: 450 });
            assert.deepStrictEqual([...result.kept].sort(), [0, 3, 4]);
            assert.deepStrictEqual([...result.liveBlobs].sort(), ['a', 'c']);
            assert.strictEqual(result.totalBytes, 400);
            // Only the newest blob fits.
            const tight = selectRetained(entries, { ...options, maxTotalBytes: 300 });
            assert.deepStrictEqual([...tight.kept].sort(), [0, 4]);
            assert.strictEqual(tight.totalBytes, 300);
            // Nothing fits: every blob goes, contentless entries newer than the last blob stay.
            const none = selectRetained(entries, { ...options, maxTotalBytes: 0 });
            assert.deepStrictEqual([...none.kept], [4]);
            assert.strictEqual(none.totalBytes, 0);
        });

        it('keeps everything when empty or within limits', () => {
            assert.strictEqual(selectRetained([], { now: 0, maxAgeMs: 1, maxTotalBytes: 0, blobBytes }).kept.size, 0);
            assert.strictEqual(selectRetained([{ time: 0, blob: 'zzz' }], { now: 0, maxAgeMs: 1, maxTotalBytes: 0, blobBytes }).kept.size, 1, 'unknown blobs weigh nothing');
        });
    });

    describe('snapshot policy', () => {

        it('ignores .git, node_modules, relative paths and the store itself', () => {
            assert.strictEqual(isIgnoredPath('/work/src/a.ts'), false);
            assert.strictEqual(isIgnoredPath('/work/.git/config'), true);
            assert.strictEqual(isIgnoredPath('/work/node_modules/x/index.js'), true);
            assert.strictEqual(isIgnoredPath('/work/.gitignore'), false);
            assert.strictEqual(isIgnoredPath('/work/my_node_modules/a.js'), false);
            assert.strictEqual(isIgnoredPath('src/a.ts'), true);
            assert.strictEqual(isIgnoredPath('/home/.forge/local-history/files/x.jsonl', '/home/.forge/local-history'), true);
            assert.strictEqual(isIgnoredPath('/home/.forge/local-history2/a', '/home/.forge/local-history'), false);
        });

        it('detects binary content by a NUL byte in the first bytes', () => {
            assert.strictEqual(looksBinary(new TextEncoder().encode('plain text\n')), false);
            assert.strictEqual(looksBinary(new Uint8Array([0x89, 0x50, 0x00, 0x47])), true);
            const late = new Uint8Array(20);
            late[15] = 0;
            late.fill(65, 0, 15);
            late.fill(65, 16);
            assert.strictEqual(looksBinary(late, 10), false);
            assert.strictEqual(looksBinary(late, 16), true);
        });

        it('caps text and binary files', () => {
            const limits = { maxFileBytes: LocalHistoryLimits.MAX_FILE_BYTES, maxBinaryBytes: LocalHistoryLimits.MAX_BINARY_BYTES };
            assert.strictEqual(withinSizeLimit(LocalHistoryLimits.MAX_FILE_BYTES, false, limits), true);
            assert.strictEqual(withinSizeLimit(LocalHistoryLimits.MAX_FILE_BYTES + 1, false, limits), false);
            assert.strictEqual(withinSizeLimit(LocalHistoryLimits.MAX_BINARY_BYTES, true, limits), true);
            assert.strictEqual(withinSizeLimit(LocalHistoryLimits.MAX_BINARY_BYTES + 1, true, limits), false);
            assert.strictEqual(withinSizeLimit(50, true, { maxFileBytes: 10, maxBinaryBytes: 100 }), false, 'the file cap wins');
        });
    });

    describe('presentation', () => {

        it('formats revision times relative to now', () => {
            const now = new Date(2026, 11, 7, 15, 0, 0).getTime();
            assert.strictEqual(formatRevisionTime(new Date(2026, 11, 7, 9, 5, 7).getTime(), now), 'Today 09:05:07');
            assert.strictEqual(formatRevisionTime(new Date(2026, 11, 6, 23, 59, 1).getTime(), now), 'Yesterday 23:59:01');
            assert.strictEqual(formatRevisionTime(new Date(2026, 11, 1, 8, 30).getTime(), now), 'Dec 1 08:30');
            assert.strictEqual(formatRevisionTime(new Date(2025, 0, 2, 8, 30).getTime(), now), 'Jan 2, 2025 08:30');
        });

        it('encodes revision ids in URI queries', () => {
            assert.strictEqual(revisionIdOfQuery(revisionQuery('1765000000000')), '1765000000000');
            assert.strictEqual(revisionIdOfQuery(revisionQuery('L12&x=y')), 'L12&x=y');
            assert.strictEqual(revisionIdOfQuery('other=1&rev=L5'), 'L5');
            assert.strictEqual(revisionIdOfQuery(''), undefined);
            assert.strictEqual(revisionIdOfQuery('rev=%E0%A4%A'), undefined);
        });

        it('moves the list selection with the keyboard', () => {
            assert.strictEqual(moveSelection(-1, 0, 'down', 10), -1);
            assert.strictEqual(moveSelection(-1, 5, 'down', 10), 0);
            assert.strictEqual(moveSelection(0, 5, 'up', 10), 0);
            assert.strictEqual(moveSelection(4, 5, 'down', 10), 4);
            assert.strictEqual(moveSelection(2, 5, 'home', 10), 0);
            assert.strictEqual(moveSelection(2, 5, 'end', 10), 4);
            assert.strictEqual(moveSelection(1, 50, 'pageDown', 10), 11);
            assert.strictEqual(moveSelection(5, 50, 'pageUp', 10), 0);
        });
    });

    describe('async helpers', () => {

        it('serializes tasks per key and survives failures', async () => {
            const mutex = new KeyedMutex();
            const log: string[] = [];
            const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
            const a1 = mutex.run('a', async () => { await delay(20); log.push('a1'); });
            const a2 = mutex.run('a', async () => { log.push('a2'); throw new Error('boom'); });
            const b1 = mutex.run('b', async () => { log.push('b1'); return 7; });
            const a3 = mutex.run('a', async () => { log.push('a3'); return 'done'; });
            await assert.rejects(a2, /boom/);
            assert.strictEqual(await b1, 7);
            assert.strictEqual(await a3, 'done');
            await a1;
            assert.deepStrictEqual(log, ['b1', 'a1', 'a2', 'a3']);
            await delay(0);
            assert.strictEqual(mutex.size, 0, 'idle keys are forgotten');
        });

        it('maps with a concurrency limit, keeping the order', async () => {
            let running = 0;
            let peak = 0;
            const result = await mapLimit([5, 1, 4, 2, 3], 2, async value => {
                running++;
                peak = Math.max(peak, running);
                await new Promise(resolve => setTimeout(resolve, value));
                running--;
                return value * 10;
            });
            assert.deepStrictEqual(result, [50, 10, 40, 20, 30]);
            assert.strictEqual(peak, 2);
            assert.deepStrictEqual(await mapLimit([], 4, async () => 1), []);
        });
    });
});
