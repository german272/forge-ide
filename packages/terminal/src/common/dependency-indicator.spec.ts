import * as assert from 'assert';
import { DependencyStatus } from './dependency-check.js';
import { DEPENDENCY_ACTION_ID, DEPENDENCY_STATUS_ID, dependencyIndicator } from './dependency-indicator.js';

const status = (state: DependencyStatus['state']): DependencyStatus => ({
    root: '/p', state, runner: 'pnpm', installCommand: 'pnpm install', declaredCount: 3, missingCount: state === 'installed' ? 0 : 3, missing: ['a', 'b', 'c']
});

describe('dependency-indicator', () => {

    it('shows a red warning and an Install button when packages are missing', () => {
        const entries = dependencyIndicator(status('missing'), 'idle');
        assert.deepStrictEqual(entries.map(entry => entry.id), [DEPENDENCY_STATUS_ID, DEPENDENCY_ACTION_ID]);
        assert.strictEqual(entries[0].text, '$(warning) Dependencies not installed');
        assert.ok(entries[0].className.includes('forge-deps-missing'));
        assert.strictEqual(entries[1].text, 'Install');
        assert.ok(entries[0].priority > entries[1].priority, 'the button comes right after the text');
    });

    it('shows a spinner while installing and Retry after a failed install', () => {
        const installing = dependencyIndicator(status('missing'), 'installing');
        assert.deepStrictEqual(installing.map(entry => entry.text), ['$(sync~spin) Installing dependencies…']);
        const failed = dependencyIndicator(status('incomplete'), 'failed');
        assert.strictEqual(failed[1].text, 'Retry');
        assert.match(failed[0].tooltip, /^`pnpm install` failed/);
    });

    it('shows nothing when installed, without package.json, or before the first check', () => {
        assert.deepStrictEqual(dependencyIndicator(status('installed'), 'idle'), []);
        assert.deepStrictEqual(dependencyIndicator(status('installed'), 'failed'), []);
        assert.deepStrictEqual(dependencyIndicator(status('none'), 'idle'), []);
        assert.deepStrictEqual(dependencyIndicator(undefined, 'installing'), []);
    });
});
