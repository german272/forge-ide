import * as assert from 'assert';
import type { RunConfiguration } from './run-group.js';
import { DEFAULT_GROUP_TITLE, filterConfigurations, groupConfigurations, isRedundantDetail, moveActive, PINNED_GROUP_TITLE, resolveActive } from './run-menu.js';

function config(id: string, extra: Partial<RunConfiguration> = {}): RunConfiguration {
    return { id, label: id, detail: `npm run ${id}`, source: 'package.json', pinned: false, running: false, failed: false, ...extra };
}

describe('run configuration menu', () => {

    const dev = config('dev');
    const build = config('build', { detail: 'tsc -b' });
    const lint = config('lint', { pinned: true });
    const make = config('all', { source: 'Makefile', detail: 'make all' });

    it('filters by name first, then by command', () => {
        assert.deepStrictEqual(filterConfigurations([dev, build, lint], '').map(c => c.id), ['dev', 'build', 'lint']);
        assert.deepStrictEqual(filterConfigurations([dev, build, lint], 'LI').map(c => c.id), ['lint']);
        const viaMake = config('x', { detail: 'make all' });
        assert.deepStrictEqual(filterConfigurations([viaMake, make], 'all').map(c => c.id), ['all', 'x'], 'name match first, then command');
        assert.deepStrictEqual(filterConfigurations([dev, build, make], 'npm').map(c => c.id), ['dev']);
        assert.deepStrictEqual(filterConfigurations([dev], 'zzz'), []);
    });

    it('groups pinned first, then by source', () => {
        const groups = groupConfigurations([dev, make, lint, build, config('x', { source: undefined })]);
        assert.deepStrictEqual(groups.map(group => [group.title, group.items.map(c => c.id)]), [
            [PINNED_GROUP_TITLE, ['lint']],
            ['package.json', ['dev', 'build']],
            ['Makefile', ['all']],
            [DEFAULT_GROUP_TITLE, ['x']]
        ]);
        assert.deepStrictEqual(groupConfigurations([]), []);
    });

    it('moves the active row with wrap-around', () => {
        const ids = ['a', 'b', 'c'];
        assert.strictEqual(moveActive(ids, 'a', 'down'), 'b');
        assert.strictEqual(moveActive(ids, 'c', 'down'), 'a');
        assert.strictEqual(moveActive(ids, 'a', 'up'), 'c');
        assert.strictEqual(moveActive(ids, undefined, 'down'), 'a');
        assert.strictEqual(moveActive(ids, undefined, 'up'), 'c');
        assert.strictEqual(moveActive(ids, 'b', 'home'), 'a');
        assert.strictEqual(moveActive(ids, 'b', 'end'), 'c');
        assert.strictEqual(moveActive([], 'a', 'down'), undefined);
    });

    it('resolves the active row after a change', () => {
        assert.strictEqual(resolveActive(['a', 'b'], 'b', 'a'), 'b');
        assert.strictEqual(resolveActive(['a', 'b'], 'gone', 'b'), 'b');
        assert.strictEqual(resolveActive(['a', 'b'], undefined, 'gone'), 'a');
        assert.strictEqual(resolveActive([], 'a', 'a'), undefined);
    });

    it('hides commands that only repeat the name', () => {
        assert.strictEqual(isRedundantDetail('build', 'yarn build'), true);
        assert.strictEqual(isRedundantDetail('perf:quick', 'yarn perf:quick'), true);
        assert.strictEqual(isRedundantDetail('dev', 'npm run dev'), true);
        assert.strictEqual(isRedundantDetail('all', 'make all'), true);
        assert.strictEqual(isRedundantDetail('build', 'tsc -b'), false);
        assert.strictEqual(isRedundantDetail('dev', 'vite --port 3000 dev'), false);
        assert.strictEqual(isRedundantDetail('dev', 'dev'), false);
    });
});
