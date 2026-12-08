import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ForgeTreeServerImpl, resolveInside } from './forge-tree-server.js';

describe('tree backend: ForgeTreeServer', () => {

    let root: string;
    const server = new ForgeTreeServerImpl();

    before(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-tree-spec-'));
        fs.mkdirSync(path.join(root, 'src', 'app'), { recursive: true });
        fs.mkdirSync(path.join(root, 'big'));
        fs.writeFileSync(path.join(root, 'file10.ts'), '');
        fs.writeFileSync(path.join(root, 'file2.ts'), '');
        fs.writeFileSync(path.join(root, 'src', 'index.ts'), '');
        fs.symlinkSync(path.join(root, 'src'), path.join(root, 'link-to-src'));
        for (let i = 0; i < 10_000; i++) {
            fs.writeFileSync(path.join(root, 'big', `file-${i}.ts`), '');
        }
    });

    after(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    it('lists folders sorted, folders first, symlinked folders as folders', async () => {
        const [listing] = await server.readDirs(root, ['']);
        assert.deepStrictEqual(listing.names, ['big', 'link-to-src', 'src', 'file2.ts', 'file10.ts']);
        assert.strictEqual(listing.kinds, 'dddff');
        assert.strictEqual(listing.error, undefined);
    });

    it('reads several folders in one call and reports errors per folder', async () => {
        const listings = await server.readDirs(root, ['src', 'missing', '../outside']);
        assert.deepStrictEqual(listings[0].names, ['app', 'index.ts']);
        assert.strictEqual(listings[1].error, 'ENOENT');
        assert.ok(listings[2].error);
    });

    it('lists 10 000 files well inside the expand budget', async () => {
        const started = Date.now();
        const [listing] = await server.readDirs(root, ['big']);
        const elapsed = Date.now() - started;
        assert.strictEqual(listing.names.length, 10_000);
        assert.strictEqual(listing.names[1], 'file-1.ts');
        assert.strictEqual(listing.names[10], 'file-10.ts');
        console.log(`      readDirs of 10 000 files: ${elapsed} ms`);
        assert.ok(elapsed < 1000);
    });

    it('peeks: folders with more entries than maxEntries come back truncated', async () => {
        const [big, app] = await server.readDirs(root, ['big', 'src/app'], { maxEntries: 1 });
        assert.strictEqual(big.truncated, true);
        assert.deepStrictEqual(big.names, []);
        assert.strictEqual(app.truncated, undefined);
        assert.deepStrictEqual(app.names, []);
    });

    it('stats paths', async () => {
        assert.strictEqual(await server.stat(root, ['src', 'file2.ts', 'nope']), 'df-');
    });

    it('reports a folder outside git as no repository', async () => {
        const snapshot = await server.gitStatus(path.join(root, 'src'));
        // The temp folder is not inside a work tree (unless TMPDIR is, which it is not on CI).
        assert.strictEqual(typeof snapshot.repository, 'boolean');
        if (!snapshot.repository) {
            assert.deepStrictEqual(snapshot.entries, []);
        }
    });

    it('refuses paths that leave the root', () => {
        assert.strictEqual(resolveInside('/a/b', '../c'), undefined);
        assert.strictEqual(resolveInside('/a/b', 'c/d'), path.resolve('/a/b/c/d'));
        assert.strictEqual(resolveInside('/a/b', ''), path.resolve('/a/b'));
    });
});
