import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FirstRunStore } from './first-run-store.js';

describe('FirstRunStore', () => {

    let dir: string;
    let marker: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-first-run-'));
        // FORGE_HOME may not exist yet on a real first launch.
        marker = path.join(dir, 'forge-home', 'first-run.json');
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('gives the dialog to exactly one of several concurrent views', async () => {
        const store = new FirstRunStore(marker);
        const views = [{}, {}, {}, {}];
        const results = await Promise.all(views.map(view => store.claim(view)));
        assert.deepEqual(results.filter(Boolean).length, 1);
        assert.equal(results[0], true);
        // Asking again later does not hand it out a second time.
        assert.equal(await store.claim(views[0]), false);
        assert.equal(await store.claim({}), false);
    });

    it('nobody gets the dialog when the marker exists', async () => {
        fs.mkdirSync(path.dirname(marker), { recursive: true });
        fs.writeFileSync(marker, JSON.stringify({ keymap: 'webstorm', theme: 'forge-dark', completedAt: 0 }));
        const store = new FirstRunStore(marker);
        assert.equal(await store.claim({}), false);
        assert.equal(await store.claim({}), false);
    });

    it('hands the claim to the next view when the claiming view goes away before completing', async () => {
        const store = new FirstRunStore(marker);
        const first = {};
        const second = {};
        assert.equal(await store.claim(first), true);
        assert.equal(await store.claim(second), false);
        store.release(second); // not the owner: no effect
        assert.equal(await store.claim({}), false);
        store.release(first);
        assert.equal(await store.claim(second), true);
        assert.ok(store.isClaimedBy(second));
    });

    it('complete() writes the marker atomically and ends the first run for everyone', async () => {
        const store = new FirstRunStore(marker, () => 1234);
        const view = {};
        assert.equal(await store.claim(view), true);
        const written = await store.complete({ keymap: 'vscode', theme: 'forge-light' });
        assert.deepEqual(written, { keymap: 'vscode', theme: 'forge-light', completedAt: 1234 });
        assert.deepEqual(JSON.parse(fs.readFileSync(marker, 'utf8')), written);
        assert.deepEqual(fs.readdirSync(path.dirname(marker)), ['first-run.json'], 'no temp files left behind');
        store.release(view);
        assert.equal(await store.claim({}), false);
        assert.deepEqual(await store.getChoice(), written);
        // A new backend (next launch) sees the marker.
        assert.equal(await new FirstRunStore(marker).claim({}), false);
    });

    it('complete() without a claim (the "Choose Keymap and Theme…" command) rewrites the marker', async () => {
        const store = new FirstRunStore(marker, () => 5);
        await store.complete({ keymap: 'webstorm', theme: 'forge-dark' });
        await store.complete({ keymap: 'vscode', theme: 'forge-dark', completedAt: 9 });
        assert.deepEqual(await store.getChoice(), { keymap: 'vscode', theme: 'forge-dark', completedAt: 9 });
    });

    it('getChoice() is undefined without a marker or with a broken one', async () => {
        const store = new FirstRunStore(marker);
        assert.equal(await store.getChoice(), undefined);
        fs.mkdirSync(path.dirname(marker), { recursive: true });
        fs.writeFileSync(marker, '{ not json');
        assert.equal(await store.getChoice(), undefined);
        // A broken marker still means "first run done".
        assert.equal(await store.claim({}), false);
    });
});
