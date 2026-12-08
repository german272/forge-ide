import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LocalHistoryStore, LocalHistoryStoreOptions } from './history-store.js';

const DAY = 24 * 60 * 60 * 1000;

describe('local history store', () => {

    let home: string;
    let work: string;
    let clock: number;

    function createStore(options: Partial<LocalHistoryStoreOptions> = {}): LocalHistoryStore {
        return new LocalHistoryStore({ dir: path.join(home, 'local-history'), now: () => clock, ...options });
    }

    function write(name: string, content: string | Uint8Array): string {
        const file = path.join(work, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
        return file;
    }

    function blobCount(store: LocalHistoryStore): number {
        const root = path.join(store.dir, 'blobs');
        return fs.existsSync(root) ? fs.readdirSync(root).flatMap(bucket => fs.readdirSync(path.join(root, bucket))).length : 0;
    }

    beforeEach(() => {
        home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-local-history-')));
        work = path.join(home, 'work');
        fs.mkdirSync(work);
        clock = Date.now();
    });
    afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

    it('snapshots saves, deduplicates identical content and serves revisions newest first', async () => {
        const store = createStore();
        const file = write('src/a.ts', 'one\n');
        assert.strictEqual(await store.snapshot([file]), 1);
        assert.strictEqual(await store.snapshot([file]), 0, 'same content is not stored twice');
        clock += 1000;
        write('src/a.ts', 'two\n');
        assert.strictEqual(await store.snapshot([file, file]), 1);
        const history = await store.history(file);
        assert.deepStrictEqual(history.map(r => r.kind), ['save', 'save']);
        assert.ok(history[0].time > history[1].time);
        assert.strictEqual((await store.content(file, history[1].id))?.bytes.toString(), 'one\n');
        assert.strictEqual((await store.content(file, history[0].id))?.bytes.toString(), 'two\n');
        assert.strictEqual(await store.content(file, '42'), undefined);
        // The same content in another file shares the blob.
        const copy = write('src/copy.ts', 'two\n');
        await store.snapshot([copy]);
        assert.strictEqual(blobCount(store), 2);
        // A fresh store (a restart) reads the journal back and still deduplicates.
        const restarted = createStore();
        assert.strictEqual((await restarted.history(file)).length, 2);
        assert.strictEqual(await restarted.snapshot([file]), 0);
    });

    it('records before-operation labels even for unchanged content, once', async () => {
        const store = createStore();
        const file = write('a.ts', 'x\n');
        await store.snapshot([file]);
        clock += 10;
        assert.strictEqual(await store.snapshot([file], { label: 'Before Checkout' }), 1);
        assert.strictEqual(await store.snapshot([file], { label: 'Before Checkout' }), 0);
        const history = await store.history(file);
        assert.deepStrictEqual(history.map(r => [r.kind, r.label]), [['before-operation', 'Before Checkout'], ['save', undefined]]);
        assert.strictEqual(blobCount(store), 1);
    });

    it('skips missing, ignored, large and folder paths without throwing', async () => {
        const store = createStore({ maxFileBytes: 100, maxBinaryBytes: 10 });
        const big = write('big.txt', 'x'.repeat(101));
        const binary = write('img.bin', new Uint8Array([1, 0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]));
        const smallBinary = write('small.bin', new Uint8Array([1, 0, 2]));
        const ignored = write('node_modules/x/index.js', 'x');
        const git = write('.git/config', 'x');
        const ok = write('ok.txt', 'ok');
        const added = await store.snapshot([path.join(work, 'missing.txt'), big, binary, smallBinary, ignored, git, work, ok, 'relative.txt']);
        assert.strictEqual(added, 2);
        const history = await store.history(smallBinary);
        assert.strictEqual(history[0].binary, true);
        assert.deepStrictEqual((await store.content(smallBinary, history[0].id))?.bytes, Buffer.from([1, 0, 2]));
        assert.deepStrictEqual(await store.history(big), []);
    });

    it('tolerates a torn journal line after a crash', async () => {
        const store = createStore();
        const file = write('a.ts', 'one');
        await store.snapshot([file]);
        fs.appendFileSync(store.journalPath(file), '{"t":12,"p":"' + file);
        // A restarted store: the torn fragment is skipped and the next append starts on a new line.
        const restarted = createStore();
        clock += 10;
        write('a.ts', 'two');
        assert.strictEqual(await restarted.snapshot([file]), 1);
        clock += 10;
        write('a.ts', 'three');
        assert.strictEqual(await restarted.snapshot([file]), 1);
        const history = await createStore().history(file);
        assert.strictEqual(history.length, 3);
        assert.deepStrictEqual(
            await Promise.all(history.map(async r => (await restarted.content(file, r.id))?.bytes.toString())),
            ['three', 'two', 'one']
        );
    });

    it('puts project labels into the history of the files under the project', async () => {
        const store = createStore();
        const a = write('a.ts', 'a1');
        const b = write('b.ts', 'b1');
        const outside = path.join(home, 'outside.ts');
        fs.writeFileSync(outside, 'o');
        await store.snapshot([a, b, outside]);
        clock += 1000;
        await store.putLabel(work, 'Release 1', [a]);
        const historyA = await store.history(a);
        assert.deepStrictEqual(historyA.map(r => [r.kind, r.label]), [['label', 'Release 1'], ['save', undefined]], 'the file label hides the project label');
        const historyB = await store.history(b);
        assert.deepStrictEqual(historyB.map(r => [r.kind, r.label, r.hasContent]), [['label', 'Release 1', true], ['save', undefined, true]]);
        assert.strictEqual((await store.content(b, historyB[0].id))?.bytes.toString(), 'b1');
        assert.deepStrictEqual((await store.history(outside)).map(r => r.kind), ['save']);
        // Labels survive a restart.
        assert.strictEqual((await createStore().history(b))[0].label, 'Release 1');
    });

    it('reverts a file and keeps the replaced content', async () => {
        const store = createStore();
        const file = write('a.ts', 'old');
        await store.snapshot([file]);
        const [old] = await store.history(file);
        clock += 10;
        write('a.ts', 'new');
        assert.strictEqual(await store.revert(file, old.id), true);
        assert.strictEqual(fs.readFileSync(file, 'utf8'), 'old');
        const history = await store.history(file);
        assert.deepStrictEqual(history.map(r => r.label), [undefined, 'Before Revert', undefined]);
        assert.strictEqual((await store.content(file, history[1].id))?.bytes.toString(), 'new');
        assert.strictEqual(await store.revert(file, 'missing'), false);
    });

    it('snapshots many files concurrently', async () => {
        const store = createStore({ concurrency: 4 });
        const files = Array.from({ length: 40 }, (_, i) => write(`many/f${i}.ts`, `content ${i % 10}`));
        assert.strictEqual(await store.snapshot(files), 40);
        assert.strictEqual(blobCount(store), 10);
        const contents = await Promise.all(files.map(async file => (await store.content(file, (await store.history(file))[0].id))?.bytes.toString()));
        assert.deepStrictEqual(contents, files.map((_, i) => `content ${i % 10}`));
    });

    describe('cleanup', () => {

        it('drops revisions older than 7 days and their unreferenced blobs', async () => {
            const start = clock;
            const store = createStore({ orphanGraceMs: 0 });
            const file = write('a.ts', 'week old');
            await store.snapshot([file]);
            await store.putLabel(work, 'Old label');
            clock = start + 3 * DAY;
            write('a.ts', 'recent');
            await store.snapshot([file]);
            const other = write('other.ts', 'gone');
            clock = start + DAY;
            await store.snapshot([other]);
            assert.strictEqual(blobCount(store), 3);

            clock = start + 7 * DAY + 1000;
            const result = await store.cleanup();
            assert.strictEqual(result.droppedRecords, 1);
            assert.strictEqual(result.droppedLabels, 1);
            assert.strictEqual(result.deletedBlobs, 1);
            assert.deepStrictEqual((await store.history(file)).map(r => r.kind), ['save']);
            assert.strictEqual(blobCount(store), 2);

            clock = start + 9 * DAY;
            const second = await createStore({ orphanGraceMs: 0 }).cleanup();
            assert.strictEqual(second.droppedRecords, 1, 'other.ts went');
            assert.strictEqual(fs.existsSync(store.journalPath(other)), false, 'empty journals are deleted');
            assert.strictEqual((await store.history(file)).length, 1);
        });

        it('drops the oldest revisions above the size limit and keeps appending afterwards', async () => {
            const store = createStore({ orphanGraceMs: 0, maxTotalBytes: 1 });
            const file = write('a.ts', 'v1 ' + 'x'.repeat(200));
            await store.snapshot([file]);
            clock += 10;
            write('a.ts', 'v2 ' + 'y'.repeat(200));
            await store.snapshot([file]);
            clock += 60_000;
            const result = await store.cleanup();
            assert.strictEqual(result.droppedRecords, 2, 'even the newest blob is over 1 byte');
            assert.strictEqual(result.deletedBlobs, 2);
            assert.strictEqual(result.totalBytes, 0);
            clock += 10;
            write('a.ts', 'v3');
            assert.strictEqual(await store.snapshot([file]), 1, 'the cached last record was updated');
            assert.strictEqual((await store.history(file)).length, 1);
        });

        it('leaves recently written blobs alone and removes stale temp files', async () => {
            const store = createStore();
            const file = write('a.ts', 'content');
            await store.snapshot([file]);
            const journal = store.journalPath(file);
            const stale = journal + '.123-abcd.tmp';
            fs.writeFileSync(stale, 'partial');
            fs.utimesSync(stale, new Date(clock - DAY), new Date(clock - DAY));
            fs.writeFileSync(path.join(store.dir, 'blobs', 'zz-orphan-not-a-blob.txt'), 'x');
            fs.rmSync(journal);
            const result = await store.cleanup();
            assert.strictEqual(result.deletedBlobs, 0, 'the orphan is younger than the grace period');
            assert.strictEqual(fs.existsSync(stale), false);
        });

        it('runs once at a time', async () => {
            const store = createStore();
            assert.strictEqual(store.cleanup(), store.cleanup());
            await store.cleanup();
        });
    });
});
