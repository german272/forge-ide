import * as assert from 'assert';
import {
    changedFlags, findOwningProject, isPathInside, projectIdFromSearch, projectsSettings, samePath, workspaceRootFromHash
} from './project-paths.js';

describe('project-paths', () => {

    describe('isPathInside', () => {
        it('respects path boundaries', () => {
            assert.ok(isPathInside('/a/b', '/a/b'));
            assert.ok(isPathInside('/a/b/c.ts', '/a/b'));
            assert.ok(isPathInside('/a/b/c.ts', '/a/b/'));
            assert.ok(!isPathInside('/a/bc', '/a/b'));
            assert.ok(!isPathInside('/a', '/a/b'));
            assert.ok(isPathInside('/x', '/'));
            assert.ok(!isPathInside('/a/b', ''));
        });
    });

    describe('samePath', () => {
        it('ignores trailing slashes', () => {
            assert.ok(samePath('/a/b/', '/a/b'));
            assert.ok(!samePath('/a/b', '/a/bc'));
            assert.ok(!samePath('', ''));
        });
    });

    describe('findOwningProject', () => {
        const projects = [
            { id: 'outer', root: '/dev/mono' },
            { id: 'inner', root: '/dev/mono/packages/app' },
            { id: 'other', root: '/dev/other' },
            { id: 'bootstrap', root: '' }
        ];

        it('lets the longest root win', () => {
            assert.strictEqual(findOwningProject('/dev/mono/packages/app/src/a.ts', projects), 'inner');
            assert.strictEqual(findOwningProject('/dev/mono/packages/lib/a.ts', projects), 'outer');
            assert.strictEqual(findOwningProject('/dev/other/x', projects), 'other');
        });

        it('finds no owner outside every root', () => {
            assert.strictEqual(findOwningProject('/dev/others/x', projects), undefined);
            assert.strictEqual(findOwningProject('/tmp/a.ts', projects), undefined);
        });
    });

    describe('URL', () => {
        it('reads the workspace root from the hash', () => {
            assert.strictEqual(workspaceRootFromHash('#/Users/me/my%20app'), '/Users/me/my app');
            assert.strictEqual(workspaceRootFromHash('#/Users/me/app'), '/Users/me/app');
            assert.strictEqual(workspaceRootFromHash(''), '');
            assert.strictEqual(workspaceRootFromHash('#'), '');
            assert.strictEqual(workspaceRootFromHash('#!empty'), '');
            assert.strictEqual(workspaceRootFromHash('#/a/%E0%A4%A'), '/a/%E0%A4%A');
        });

        it('reads the project id from the query', () => {
            assert.strictEqual(projectIdFromSearch('?port=3000&forgeProject=abc-1'), 'abc-1');
            assert.strictEqual(projectIdFromSearch('?port=3000'), undefined);
            assert.strictEqual(projectIdFromSearch('?forgeProject='), undefined);
        });
    });

    describe('projectsSettings', () => {
        it('converts minutes, clamps the warm limit to 1 and hibernation to 0 (never)', () => {
            assert.deepStrictEqual(projectsSettings(3, 10), { warmLimit: 3, hibernateAfterMs: 600_000 });
            assert.deepStrictEqual(projectsSettings(0, 0.5), { warmLimit: 1, hibernateAfterMs: 0 });
            assert.deepStrictEqual(projectsSettings(2.7, 5), { warmLimit: 2, hibernateAfterMs: 300_000 });
            assert.deepStrictEqual(projectsSettings(4, -3), { warmLimit: 4, hibernateAfterMs: 0 });
        });

        it('falls back to defaults for garbage: 5 warm, never by timer', () => {
            assert.deepStrictEqual(projectsSettings('x', undefined), { warmLimit: 5, hibernateAfterMs: 0 });
            assert.deepStrictEqual(projectsSettings(Number.NaN, Infinity), { warmLimit: 5, hibernateAfterMs: 0 });
        });
    });

    describe('changedFlags', () => {
        it('sends only what changed', () => {
            assert.deepStrictEqual(changedFlags({}, { busy: false }), { busy: false });
            assert.strictEqual(changedFlags({ busy: true }, { busy: true }), undefined);
            assert.deepStrictEqual(changedFlags({ busy: true, dirtyEditors: false }, { busy: true, dirtyEditors: true }), { dirtyEditors: true });
            assert.strictEqual(changedFlags({ busy: true }, { busy: undefined }), undefined);
        });
    });
});
