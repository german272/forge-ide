import * as assert from 'assert';
import { attributeCpuProfile, CpuProfileData, PluginFolderIndex, scriptPath, selfTimeByNode } from './cpu-attribution.js';

const node = (id: number, functionName: string, url = '') => ({ id, callFrame: { functionName, url } });

describe('cpu-attribution', () => {
    it('turns file URLs into paths and drops non-file scripts', () => {
        assert.strictEqual(scriptPath('file:///Users/me/plug%20ins/a.js'), '/Users/me/plug ins/a.js');
        assert.strictEqual(scriptPath('/abs/path.js'), '/abs/path.js');
        assert.strictEqual(scriptPath('node:internal/timers'), '');
        assert.strictEqual(scriptPath(''), '');
    });

    it('matches the deepest plugin folder, not folders that only share a prefix', () => {
        const index = new PluginFolderIndex([
            { id: 'a.outer', folder: '/plugins/outer' },
            { id: 'a.inner', folder: '/plugins/outer/node_modules/inner/' },
            { id: 'a.other', folder: '/plugins/out' }
        ]);
        assert.strictEqual(index.pluginOf('/plugins/outer/dist/main.js'), 'a.outer');
        assert.strictEqual(index.pluginOf('/plugins/outer/node_modules/inner/x.js'), 'a.inner');
        assert.strictEqual(index.pluginOf('/plugins/outerx/main.js'), undefined);
        assert.strictEqual(index.pluginOf('/plugins/out/main.js'), 'a.other');
        assert.strictEqual(index.pluginOf(''), undefined);
    });

    it('gives each sample the time until the next one, the last until endTime', () => {
        const profile: CpuProfileData = {
            nodes: [node(1, '(root)'), node(2, 'a'), node(3, 'b')],
            startTime: 1000,
            endTime: 1100,
            samples: [2, 3, 2],
            timeDeltas: [10, 30, 20]
        };
        // stamps 1010, 1040, 1060 → durations 30, 20, 40
        const self = selfTimeByNode(profile);
        assert.strictEqual(self.get(2), 70);
        assert.strictEqual(self.get(3), 20);
    });

    it('attributes self time to plugins by script folder, idle / GC / program are not busy', () => {
        const profile: CpuProfileData = {
            nodes: [
                node(1, '(root)'),
                node(2, '(idle)'),
                node(3, 'activate', 'file:///p/pub.slow/dist/extension.js'),
                node(4, 'helper', '/p/pub.slow/node_modules/lib/index.js'),
                node(5, 'onDidChange', 'file:///p/pub.fast/main.js'),
                node(6, 'dispatch', 'file:///app/lib/backend/plugin-host.js'),
                node(7, '(garbage collector)'),
                node(8, '(program)')
            ],
            startTime: 0,
            endTime: 10_000_000,
            // Each sample lasts 1 ms (1000 µs): [idle×4, slow×3, helper×1, fast×1, theia×2, gc×1, program×1, idle]
            samples: [2, 2, 2, 2, 3, 3, 3, 4, 5, 6, 6, 7, 8, 2],
            timeDeltas: [0, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000]
        };
        const result = attributeCpuProfile(profile, [
            { id: 'pub.slow', folder: '/p/pub.slow' },
            { id: 'pub.fast', folder: '/p/pub.fast' },
            { id: 'pub.idle', folder: '/p/pub.idle' }
        ], 42);
        assert.strictEqual(result.recordedAt, 42);
        assert.strictEqual(result.durationMs, 10_000);
        assert.deepStrictEqual(result.plugins, [{ id: 'pub.slow', selfMs: 4 }, { id: 'pub.fast', selfMs: 1 }]);
        assert.strictEqual(result.busyMs, 7);
        assert.strictEqual(result.otherMs, 2);
    });

    it('copes with an empty profile', () => {
        const result = attributeCpuProfile({ nodes: [], startTime: 5, endTime: 5 }, [], 1);
        assert.deepStrictEqual(result, { recordedAt: 1, durationMs: 0, busyMs: 0, plugins: [], otherMs: 0 });
    });
});
