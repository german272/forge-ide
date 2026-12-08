import * as assert from 'assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PluginEnablementStore } from './enablement-store.js';

describe('PluginEnablementStore', () => {
    let home: string;

    beforeEach(() => {
        home = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-enablement-'));
    });

    afterEach(() => {
        fs.rmSync(home, { recursive: true, force: true });
    });

    it('reads nothing disabled for a new project and stores changes in projects/<id>/plugins.json', async () => {
        const store = new PluginEnablementStore(home);
        assert.deepStrictEqual(await store.read('p1'), { disabled: [] });
        assert.deepStrictEqual(await store.setDisabled('p1', 'Vscode.Markdown', true), { disabled: ['vscode.markdown'] });
        const file = path.join(home, 'projects', 'p1', 'plugins.json');
        assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { disabled: ['vscode.markdown'] });
        // Another project is untouched; a fresh store reads the file back.
        assert.deepStrictEqual(await new PluginEnablementStore(home).read('p2'), { disabled: [] });
        assert.deepStrictEqual(await new PluginEnablementStore(home).read('p1'), { disabled: ['vscode.markdown'] });
        assert.deepStrictEqual(await store.setDisabled('p1', 'vscode.markdown', false), { disabled: [] });
    });

    it('serializes concurrent changes of one project', async () => {
        const store = new PluginEnablementStore(home);
        const ids = Array.from({ length: 12 }, (_, i) => `pub.plugin${String(i).padStart(2, '0')}`);
        await Promise.all(ids.map(id => store.setDisabled('p', id, true)));
        assert.deepStrictEqual((await store.read('p')).disabled, ids);
        assert.deepStrictEqual(fs.readdirSync(path.join(home, 'projects', 'p')), ['plugins.json']);
    });

    it('keeps unknown keys and survives a corrupt file', async () => {
        const dir = path.join(home, 'projects', 'p');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'plugins.json'), '{"disabled":["a.a"],"future":{"x":1}}');
        const store = new PluginEnablementStore(home);
        await store.setDisabled('p', 'b.b', true);
        assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'plugins.json'), 'utf8')), { disabled: ['a.a', 'b.b'], future: { x: 1 } });
        fs.writeFileSync(path.join(dir, 'plugins.json'), '{oops');
        assert.deepStrictEqual(await store.read('p'), { disabled: [] });
    });

    it('rejects unsafe project ids', async () => {
        const store = new PluginEnablementStore(home);
        await assert.rejects(() => store.setDisabled('../x', 'a.a', true), /Invalid project id/);
        await assert.rejects(() => store.read('a/b'), /Invalid project id/);
    });
});
