import * as assert from 'assert';
import { CommitSelectionModel } from './commit-selection-model.js';

describe('commit selection model', () => {

    const file = (path: string, defaultIncluded: boolean, signature = 'modified:.M') => ({ path, defaultIncluded, signature });

    it('includes files by their default when they first appear and keeps the user\'s choice afterwards', () => {
        const model = new CommitSelectionModel();
        assert.deepStrictEqual(model.sync([file('/a', true), file('/b', false)]).sort(), ['/a', '/b']);
        assert.strictEqual(model.inclusion('/a'), 'all');
        assert.strictEqual(model.inclusion('/b'), 'none');
        model.setIncluded('/a', false);
        assert.deepStrictEqual(model.sync([file('/a', true), file('/b', false)]), []);
        assert.strictEqual(model.inclusion('/a'), 'none');
    });

    it('forgets files whose change disappeared', () => {
        const model = new CommitSelectionModel();
        model.sync([file('/a', false)]);
        model.setIncluded('/a', true);
        assert.deepStrictEqual(model.sync([]), ['/a']);
        model.sync([file('/a', false)]);
        assert.strictEqual(model.inclusion('/a'), 'none');
    });

    it('excludes single hunks of an included file', () => {
        const model = new CommitSelectionModel();
        model.sync([file('/a', true)]);
        assert.ok(model.setHunkIncluded('/a', 'h1', false));
        assert.strictEqual(model.inclusion('/a'), 'partial');
        assert.ok(!model.isHunkIncluded('/a', 'h1'));
        assert.ok(model.isHunkIncluded('/a', 'h2'));
        assert.deepStrictEqual(model.resolveHunks('/a', ['h1', 'h2', 'h3']), ['h2', 'h3']);
        model.setHunkIncluded('/a', 'h1', true);
        assert.strictEqual(model.inclusion('/a'), 'all');
    });

    it('ticking a hunk of an excluded file includes only that hunk', () => {
        const model = new CommitSelectionModel();
        model.sync([file('/a', false)]);
        model.setHunkIncluded('/a', 'h2', true);
        assert.strictEqual(model.inclusion('/a'), 'partial');
        assert.deepStrictEqual(model.resolveHunks('/a', ['h1', 'h2']), ['h2']);
        model.setHunkIncluded('/a', 'h2', false);
        assert.strictEqual(model.inclusion('/a'), 'none');
    });

    it('resolves to the whole file when every current hunk is included, ignoring stale ids', () => {
        const model = new CommitSelectionModel();
        model.sync([file('/a', true)]);
        model.setHunkIncluded('/a', 'old', false);
        assert.strictEqual(model.resolveHunks('/a', ['h1', 'h2']), 'all');
        model.setIncluded('/a', false);
        assert.strictEqual(model.resolveHunks('/a', ['h1']), 'none');
    });

    it('drops hunk choices when the change itself changes', () => {
        const model = new CommitSelectionModel();
        model.sync([file('/a', true)]);
        model.setHunkIncluded('/a', 'h1', false);
        model.sync([file('/a', true, 'modified:MM')]);
        assert.strictEqual(model.inclusion('/a'), 'all');
    });

    it('setIncluded resets a partial choice', () => {
        const model = new CommitSelectionModel();
        model.sync([file('/a', true)]);
        model.setHunkIncluded('/a', 'h1', false);
        assert.ok(model.setIncluded('/a', true));
        assert.strictEqual(model.inclusion('/a'), 'all');
        assert.ok(!model.setIncluded('/unknown', true));
    });
});
