import * as assert from 'assert';
import { RunConfiguration, runGroupView } from './run-group.js';

const config = (id: string, running = false): RunConfiguration => ({ id, label: id, pinned: false, running, failed: false });

describe('title bar run group', () => {

    it('is disabled without a provider or configurations', () => {
        assert.deepStrictEqual(runGroupView(undefined), { enabled: false, label: 'No configurations', canRun: false, canStop: false });
        assert.strictEqual(runGroupView({ configurations: [], selectedId: undefined }).enabled, false);
    });

    it('shows the selected configuration, else the first; Stop only while it runs', () => {
        const configurations = [config('dev', true), config('build')];
        const first = runGroupView({ configurations, selectedId: undefined });
        assert.strictEqual(first.label, 'dev');
        assert.strictEqual(first.canStop, true);
        const build = runGroupView({ configurations, selectedId: 'build' });
        assert.strictEqual(build.label, 'build');
        assert.strictEqual(build.canStop, false);
        assert.strictEqual(runGroupView({ configurations, selectedId: 'gone' }).label, 'dev');
    });
});
