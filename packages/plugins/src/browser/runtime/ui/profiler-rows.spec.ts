import * as assert from 'assert';
import type { PluginProfilerSnapshot } from '../../../common/profiler-protocol.js';
import { buildRows, formatMb, formatMs, hostSummary, sortRows, stateLabel } from './profiler-rows.js';

const snapshot: PluginProfilerSnapshot = {
    available: true,
    hostPid: 7,
    hostUptimeMs: 65_000,
    hookOverheadMs: 1.24,
    memory: { processMb: 181.6, heapUsedMb: 40.2 },
    plugins: [
        { id: 'a.fast', state: 'activated', loadMs: 1, activateMs: 2, activationCpuMs: 1, heapDeltaMb: 0.1 },
        { id: 'b.slow', state: 'activated', loadMs: 40, activateMs: 300, activationCpuMs: 120, heapDeltaMb: 12 },
        { id: 'c.broken', state: 'failed', loadMs: 3, error: 'boom' },
        { id: 'd.theme', state: 'activated', declarative: true }
    ],
    lastCpuProfile: { recordedAt: 0, durationMs: 10_000, busyMs: 500, otherMs: 100, plugins: [{ id: 'b.slow', selfMs: 400 }] }
};

describe('profiler-rows', () => {
    it('merges CPU profile shares and project-disabled plugins', () => {
        const rows = buildRows(snapshot, ['b.slow', 'e.off']);
        assert.deepStrictEqual(rows.map(r => [r.id, r.profileMs, r.disabledForProject]), [
            ['a.fast', 0, false], ['b.slow', 400, true], ['c.broken', 0, false], ['d.theme', undefined, false], ['e.off', undefined, true]
        ]);
        assert.deepStrictEqual(rows.map(stateLabel), ['activated', 'activated', 'failed', 'no code', 'disabled for project']);
    });

    it('sorts numbers descending with empty values last, text ascending', () => {
        const rows = buildRows(snapshot, ['e.off']);
        assert.deepStrictEqual(sortRows(rows, 'activate', true).map(r => r.id), ['b.slow', 'a.fast', 'c.broken', 'd.theme', 'e.off']);
        assert.deepStrictEqual(sortRows(rows, 'activate', false).map(r => r.id), ['a.fast', 'b.slow', 'c.broken', 'd.theme', 'e.off']);
        assert.deepStrictEqual(sortRows(rows, 'plugin', false).map(r => r.id), ['a.fast', 'b.slow', 'c.broken', 'd.theme', 'e.off']);
    });

    it('formats numbers and the host line', () => {
        assert.strictEqual(formatMs(undefined), '');
        assert.strictEqual(formatMs(0.04), '<0.1');
        assert.strictEqual(formatMs(12.345), '12.3');
        assert.strictEqual(formatMs(1234.5), '1235');
        assert.strictEqual(formatMb(1.25), '+1.3');
        assert.strictEqual(formatMb(-0.5), '-0.5');
        assert.strictEqual(hostSummary(snapshot), 'Plugin host pid 7 · memory 182 MB · JS heap 40 MB · up 1 min 5 s · profiler overhead 1.2 ms');
        assert.match(hostSummary({ available: false, plugins: [] }), /No plugin host profiler/);
    });
});
