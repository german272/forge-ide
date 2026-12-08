import * as assert from 'assert';
import * as fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import type { PluginMainInfo } from '../common/runtime/activation-records.js';
import { PluginHostProfiler } from './hook-runtime.js';

type Internals = Parameters<PluginHostProfiler['matchPluginMain']>[0];

/** Exposes the load path without patching Module._load of the test process. */
class TestProfiler extends PluginHostProfiler {
    load(info: PluginMainInfo, file: string): unknown {
        return this.loadPluginMain(info, () => createRequire(__filenameOf())(file));
    }
}

function __filenameOf(): string {
    return path.join(os.tmpdir(), 'forge-hook-spec-parent.js');
}

function writePlugin(root: string, folder: string, manifest: object, files: Record<string, string>): string {
    const dir = path.join(root, folder);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest));
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), content);
    }
    return fs.realpathSync(dir);
}

describe('PluginHostProfiler (hook)', () => {
    let root: string;
    const internals = Module as unknown as Internals;
    const parent = { filename: '/app/lib/backend/plugin-host.js' };

    before(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-hook-'));
    });

    after(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    it('recognises a VS Code plugin main by its absolute path, ignores other requires', () => {
        const dir = writePlugin(root, 'Pub.Good', { name: 'Good', publisher: 'Pub', version: '2.0.0', main: './dist/ext', engines: { vscode: '^1.80.0' } }, {
            'dist/ext.js': 'exports.activate = () => 1;',
            'dist/other.js': 'module.exports = 2;'
        });
        const profiler = new TestProfiler('t', '/none');
        const info = profiler.matchPluginMain(internals, path.join(dir, 'dist/ext'), parent, false);
        assert.deepStrictEqual(info, { id: 'pub.good', version: '2.0.0', folder: dir, startMethod: 'activate' });
        assert.strictEqual(profiler.matchPluginMain(internals, path.join(dir, 'dist/other.js'), parent, false), undefined);
        assert.strictEqual(profiler.matchPluginMain(internals, './dist/ext', parent, false), undefined);
        assert.strictEqual(profiler.matchPluginMain(internals, 'fs', parent, false), undefined);
        assert.strictEqual(profiler.matchPluginMain(internals, path.join(root, 'missing.js'), parent, false), undefined);
        const theia = writePlugin(root, 'theia-plugin', { name: 'tp', main: 'x.js', theiaPlugin: { backend: 'lib/backend.js' }, engines: { theiaPlugin: 'next' } }, { 'lib/backend.js': 'exports.start = () => 1;' });
        assert.deepStrictEqual(profiler.matchPluginMain(internals, path.join(theia, 'lib/backend.js'), parent, false),
            { id: '<unpublished>.tp', version: undefined, folder: theia, startMethod: 'start' });
    });

    it('wraps activate transparently: same result, this, errors and other exports', async () => {
        const dir = writePlugin(root, 'pub.wrap', { name: 'wrap', publisher: 'pub', main: 'main.js', engines: { vscode: '*' } }, {
            'main.js': `
                const api = { answer: 42 };
                exports.helper = () => 'help';
                exports.activate = async function (ctx) { exports.seenThis = this; exports.seenCtx = ctx; await new Promise(r => setTimeout(r, 5)); return api; };
                exports.api = api;`
        });
        const profiler = new TestProfiler('t', '/none');
        const info = profiler.matchPluginMain(internals, path.join(dir, 'main.js'), parent, false)!;
        const exports = profiler.load(info, path.join(dir, 'main.js')) as Record<string, unknown> & { activate(ctx: object): Promise<unknown> };
        assert.strictEqual(profiler.snapshot().plugins[0].state, 'loaded');
        assert.strictEqual((exports.helper as () => string)(), 'help');
        const context = { subscriptions: [] };
        const result = await exports.activate.apply(globalThis, [context]);
        assert.strictEqual(result, exports.api);
        assert.strictEqual(exports.seenThis, globalThis);
        assert.strictEqual(exports.seenCtx, context);
        // The plugin's own view of its exports is untouched.
        assert.notStrictEqual(createRequire(__filenameOf())(path.join(dir, 'main.js')).activate, exports.activate);
        await new Promise(resolve => setTimeout(resolve, 0));
        const [record] = profiler.snapshot().plugins;
        assert.strictEqual(record.id, 'pub.wrap');
        assert.strictEqual(record.state, 'activated');
        assert.ok(record.activateMs !== undefined && record.activateMs >= 4, `activateMs ${record.activateMs}`);
        assert.ok(record.loadMs !== undefined && record.activationCpuMs !== undefined && record.heapDeltaMb !== undefined);
    });

    it('records failures and rethrows the very same error', async () => {
        const dir = writePlugin(root, 'pub.fail', { name: 'fail', publisher: 'pub', main: 'main.js', engines: { vscode: '*' } }, {
            'main.js': 'exports.activate = () => { throw new Error("activation broke"); };'
        });
        const loadFails = writePlugin(root, 'pub.loadfail', { name: 'loadfail', publisher: 'pub', main: 'main.js', engines: { vscode: '*' } }, {
            'main.js': 'throw new Error("load broke");'
        });
        const profiler = new TestProfiler('t', '/none');
        const exports = profiler.load(profiler.matchPluginMain(internals, path.join(dir, 'main.js'), parent, false)!, path.join(dir, 'main.js')) as { activate(): unknown };
        assert.throws(() => exports.activate(), /activation broke/);
        assert.throws(() => profiler.load(profiler.matchPluginMain(internals, path.join(loadFails, 'main.js'), parent, false)!, path.join(loadFails, 'main.js')), /load broke/);
        const states = Object.fromEntries(profiler.snapshot().plugins.map(r => [r.id, [r.state, r.error]]));
        assert.deepStrictEqual(states, { 'pub.fail': ['failed', 'activation broke'], 'pub.loadfail': ['failed', 'load broke'] });
    });

    it('leaves exports without activate and frozen activate alone', () => {
        const dir = writePlugin(root, 'pub.plain', { name: 'plain', publisher: 'pub', main: 'main.js', engines: { vscode: '*' } }, {
            'main.js': 'module.exports = { value: 1 };'
        });
        const frozen = writePlugin(root, 'pub.frozen', { name: 'frozen', publisher: 'pub', main: 'main.js', engines: { vscode: '*' } }, {
            'main.js': 'module.exports = Object.freeze({ activate() { return 1; } });'
        });
        const profiler = new TestProfiler('t', '/none');
        const plain = profiler.load(profiler.matchPluginMain(internals, path.join(dir, 'main.js'), parent, false)!, path.join(dir, 'main.js'));
        assert.strictEqual(plain, createRequire(__filenameOf())(path.join(dir, 'main.js')));
        const frozenExports = profiler.load(profiler.matchPluginMain(internals, path.join(frozen, 'main.js'), parent, false)!, path.join(frozen, 'main.js'));
        assert.strictEqual(frozenExports, createRequire(__filenameOf())(path.join(frozen, 'main.js')));
        const states = Object.fromEntries(profiler.snapshot().plugins.map(r => [r.id, r.state]));
        assert.deepStrictEqual(states, { 'pub.plain': 'activated', 'pub.frozen': 'loaded' });
        // A plugin requiring its own files by absolute path is not another plugin load.
        assert.strictEqual(profiler.matchPluginMain(internals, path.join(dir, 'main.js'), { filename: path.join(dir, 'lib/x.js') }, false), undefined);
    });

    it('records a CPU profile and attributes it to the plugin folder', async function () {
        this.timeout(10_000);
        const dir = writePlugin(root, 'pub.burn', { name: 'burn', publisher: 'pub', main: 'main.js', engines: { vscode: '*' } }, {
            'main.js': `exports.activate = () => ({ burn(ms) { const end = Date.now() + ms; let x = 0; while (Date.now() < end) { x += Math.sqrt(x + 1); } return x; } });`
        });
        const profiler = new TestProfiler('t', '/none');
        const exports = profiler.load(profiler.matchPluginMain(internals, path.join(dir, 'main.js'), parent, false)!, path.join(dir, 'main.js')) as { activate(): { burn(ms: number): number } };
        const api = exports.activate();
        const recording = profiler.recordCpuProfile(1);
        const timer = setInterval(() => api.burn(40), 50);
        await recording;
        clearInterval(timer);
        const profile = profiler.snapshot().lastCpuProfile!;
        assert.ok(profile.durationMs >= 900, `duration ${profile.durationMs}`);
        const share = profile.plugins.find(p => p.id === 'pub.burn');
        assert.ok(share && share.selfMs > 200, `pub.burn self time: ${JSON.stringify(profile)}`);
    });
});
