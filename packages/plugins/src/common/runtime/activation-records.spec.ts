import * as assert from 'assert';
import { ActivationRecords, errorMessage, PluginMainInfo, unversionedPluginId } from './activation-records.js';

const MB = 1024 * 1024;
const info = (id: string, folder = `/plugins/${id}`): PluginMainInfo => ({ id, folder, startMethod: 'activate', version: '1.0.0' });
const at = (time: number, cpuMs: number, heapMb: number) => ({ time, cpuMs, heapBytes: heapMb * MB });

describe('activation-records', () => {
    it('builds ids like Theia', () => {
        assert.strictEqual(unversionedPluginId('Vscode', 'Markdown'), 'vscode.markdown');
        assert.strictEqual(unversionedPluginId(undefined, 'x'), '<unpublished>.x');
    });

    it('times load, activate (async), CPU up to the end of the synchronous part, heap growth', () => {
        const records = new ActivationRecords();
        records.beginLoad(info('pub.a'), at(100, 50, 10));
        assert.strictEqual(records.snapshot()[0].state, 'activating');
        records.loadSucceeded('pub.a', at(112.34, 58, 12), true);
        assert.strictEqual(records.snapshot()[0].state, 'loaded');
        records.activateStarted('pub.a', at(120, 59, 12));
        records.activateReturned('pub.a', 70);
        assert.strictEqual(records.snapshot()[0].state, 'activating');
        records.activateSettled('pub.a', at(150, 90, 15.5));
        const [record] = records.snapshot();
        assert.deepStrictEqual(record, {
            id: 'pub.a', version: '1.0.0', state: 'activated', startedAt: 100,
            loadMs: 12.3, activateMs: 30, activationCpuMs: 20, heapDeltaMb: 5.5
        });
    });

    it('a module without activate is active once loaded', () => {
        const records = new ActivationRecords();
        records.beginLoad(info('pub.exports'), at(10, 1, 1));
        records.loadSucceeded('pub.exports', at(15, 3, 1), false);
        const [record] = records.snapshot();
        assert.strictEqual(record.state, 'activated');
        assert.strictEqual(record.loadMs, 5);
        assert.strictEqual(record.activationCpuMs, 2);
        assert.strictEqual(record.activateMs, undefined);
    });

    it('records load and activation failures with the message', () => {
        const records = new ActivationRecords();
        records.beginLoad(info('pub.broken'), at(1, 0, 0));
        records.loadFailed('pub.broken', at(3, 1, 0), new Error('Cannot find module x'));
        records.beginLoad(info('pub.throws'), at(5, 0, 0));
        records.loadSucceeded('pub.throws', at(6, 0, 0), true);
        records.activateStarted('pub.throws', at(7, 0, 0));
        records.activateSettled('pub.throws', at(9, 1, 0), 'boom', true);
        // Settling twice (e.g. a thenable calling back again) changes nothing.
        records.activateSettled('pub.throws', at(20, 5, 0));
        const [broken, throws] = records.snapshot();
        assert.strictEqual(broken.state, 'failed');
        assert.strictEqual(broken.error, 'Cannot find module x');
        assert.strictEqual(throws.state, 'failed');
        assert.strictEqual(throws.error, 'boom');
        assert.strictEqual(throws.activateMs, 2);
    });

    it('orders by start, restarts a record on a new load, knows plugin folders', () => {
        const records = new ActivationRecords();
        records.beginLoad(info('pub.b'), at(20, 0, 0));
        records.beginLoad(info('pub.a'), at(10, 0, 0));
        assert.deepStrictEqual(records.snapshot().map(r => r.id), ['pub.a', 'pub.b']);
        records.loadSucceeded('pub.a', at(11, 0, 0), false);
        records.beginLoad(info('pub.a'), at(30, 0, 0));
        assert.strictEqual(records.snapshot()[1].state, 'activating');
        assert.ok(records.isInsidePluginFolder('/plugins/pub.a/dist/x.js'));
        assert.ok(!records.isInsidePluginFolder('/plugins/pub.ab/x.js'));
        assert.deepStrictEqual(records.folders().map(f => f.folder).sort(), ['/plugins/pub.a', '/plugins/pub.b']);
        // Unknown ids are ignored.
        records.activateStarted('nope', at(1, 1, 1));
        assert.strictEqual(records.has('nope'), false);
    });

    it('formats any thrown value', () => {
        assert.strictEqual(errorMessage(new TypeError('bad')), 'bad');
        assert.strictEqual(errorMessage({ code: 1 }), '{"code":1}');
        assert.strictEqual(errorMessage(undefined), 'undefined');
    });
});
