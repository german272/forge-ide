import * as assert from 'assert';
import {
    applyPlan, baseName, chainOf, compactTail, DirEntry, flatten, isEqualOrDescendant, isRowExpanded, parentPath, pathDepth,
    planChanges, ProjectTreeModel
} from './tree-model.js';

const dir = (name: string): DirEntry => ({ name, isDir: true });
const file = (name: string): DirEntry => ({ name, isDir: false });

function labels(model: ProjectTreeModel, compact = false): string[] {
    return flatten(model, { compact }).map(row => `${'  '.repeat(row.depth)}${row.label}`);
}

/** root: src/ (app/ (main.ts), index.ts), test/, package.json */
function sample(): ProjectTreeModel {
    const model = new ProjectTreeModel('project');
    model.setChildren('', [dir('src'), dir('test'), file('package.json')]);
    model.setChildren('src', [dir('app'), file('index.ts')]);
    model.setChildren('src/app', [file('main.ts')]);
    return model;
}

describe('tree model paths', () => {
    it('splits and measures paths', () => {
        assert.strictEqual(parentPath('a/b/c'), 'a/b');
        assert.strictEqual(parentPath('a'), '');
        assert.strictEqual(baseName('a/b/c.ts'), 'c.ts');
        assert.strictEqual(pathDepth(''), 0);
        assert.strictEqual(pathDepth('a/b'), 2);
        assert.ok(isEqualOrDescendant('a/b', 'a'));
        assert.ok(isEqualOrDescendant('a', 'a'));
        assert.ok(!isEqualOrDescendant('ab', 'a'));
        assert.ok(isEqualOrDescendant('x', ''));
    });
});

describe('tree model', () => {

    it('shows only the root children until folders are expanded', () => {
        const model = sample();
        assert.deepStrictEqual(labels(model), ['src', 'test', 'package.json']);
        assert.ok(model.isLoaded('src'));
        assert.ok(!model.isLoaded('test'));
    });

    it('expands and collapses folders', () => {
        const model = sample();
        assert.ok(model.setExpanded('src', true));
        assert.deepStrictEqual(labels(model), ['src', '  app', '  index.ts', 'test', 'package.json']);
        model.setExpanded('src/app', true);
        assert.deepStrictEqual(labels(model), ['src', '  app', '    main.ts', '  index.ts', 'test', 'package.json']);
        model.setExpanded('src', false);
        assert.deepStrictEqual(labels(model), ['src', 'test', 'package.json']);
        // State below a collapsed folder is kept.
        model.setExpanded('src', true);
        assert.strictEqual(labels(model).length, 6);
        assert.deepStrictEqual(model.expandedPaths(), ['src', 'src/app']);
        model.collapseAll();
        assert.deepStrictEqual(labels(model), ['src', 'test', 'package.json']);
    });

    it('does not expand files, unknown paths or the root', () => {
        const model = sample();
        assert.ok(!model.setExpanded('package.json', true));
        assert.ok(!model.setExpanded('nope', true));
        assert.ok(!model.setExpanded('', false));
    });

    it('keeps node state when a folder is read again and drops vanished children', () => {
        const model = sample();
        model.setExpanded('src', true);
        model.setExpanded('src/app', true);
        const app = model.get('src/app');
        model.setChildren('src', [dir('app'), file('extra.ts')]);
        assert.strictEqual(model.get('src/app'), app);
        assert.ok(model.get('src/app/main.ts'));
        assert.strictEqual(model.get('src/index.ts'), undefined);
        assert.deepStrictEqual(labels(model), ['src', '  app', '    main.ts', '  extra.ts', 'test', 'package.json']);
        // A file that became a folder is a new node.
        model.setChildren('src', [dir('app'), dir('extra.ts')]);
        assert.ok(model.get('src/extra.ts')?.isDir);
    });

    it('lists loaded folders', () => {
        assert.deepStrictEqual(sample().loadedPaths(), ['', 'src', 'src/app']);
    });

    it('flattens 10 000 children fast', () => {
        const model = new ProjectTreeModel('big');
        model.setChildren('', [dir('big')]);
        model.setChildren('big', Array.from({ length: 10_000 }, (_, i) => file(`file-${i}.ts`)));
        model.setExpanded('big', true);
        const started = Date.now();
        const rows = flatten(model, { compact: true });
        const elapsed = Date.now() - started;
        assert.strictEqual(rows.length, 10_001);
        assert.strictEqual(rows[1].depth, 1);
        assert.ok(elapsed < 50, `flatten took ${elapsed} ms`);
    });
});

describe('tree model: compact middle packages', () => {

    function chainModel(): ProjectTreeModel {
        const model = new ProjectTreeModel('project');
        model.setChildren('', [dir('src'), file('README.md')]);
        model.setChildren('src', [dir('main')]);
        model.setChildren('src/main', [dir('java')]);
        model.setChildren('src/main/java', [file('App.java'), file('Util.java')]);
        return model;
    }

    it('shows a chain of single-child folders in one row', () => {
        const model = chainModel();
        assert.deepStrictEqual(labels(model, true), ['src/main/java', 'README.md']);
        const row = flatten(model, { compact: true })[0];
        assert.strictEqual(row.node.path, 'src/main/java');
        assert.strictEqual(row.head.path, 'src');
        assert.deepStrictEqual(chainOf(row).map(node => node.path), ['src', 'src/main', 'src/main/java']);
        assert.strictEqual(compactTail(model.get('src')!), model.get('src/main/java'));
        assert.ok(!isRowExpanded(row));
    });

    it('expands a chain row only when every folder of the chain is expanded', () => {
        const model = chainModel();
        model.setExpanded('src', true);
        model.setExpanded('src/main', true);
        assert.ok(!isRowExpanded(flatten(model, { compact: true })[0]));
        model.setExpanded('src/main/java', true);
        assert.ok(isRowExpanded(flatten(model, { compact: true })[0]));
        assert.deepStrictEqual(labels(model, true), ['src/main/java', '  App.java', '  Util.java', 'README.md']);
        assert.deepStrictEqual(labels(model, false), ['src', '  main', '    java', '      App.java', '      Util.java', 'README.md']);
    });

    it('breaks the chain when a sibling appears', () => {
        const model = chainModel();
        ['src', 'src/main', 'src/main/java'].forEach(path => model.setExpanded(path, true));
        model.add('src/main/resources', true);
        assert.deepStrictEqual(labels(model, true), ['src/main', '  java', '    App.java', '    Util.java', '  resources', 'README.md']);
    });

    it('does not compact a folder with a single file or an unread folder', () => {
        const model = new ProjectTreeModel('project');
        model.setChildren('', [dir('a'), dir('b')]);
        model.setChildren('a', [file('only.ts')]);
        assert.deepStrictEqual(labels(model, true), ['a', 'b']);
    });
});

describe('tree model: incremental updates', () => {

    it('inserts at the sorted position and removes subtrees', () => {
        const model = sample();
        model.setExpanded('src', true);
        assert.ok(model.add('src/zeta.ts', false));
        assert.ok(model.add('src/beta', true));
        assert.ok(!model.add('src/beta', true), 'no duplicates');
        assert.ok(!model.add('test/x.ts', false), 'parent not loaded');
        assert.deepStrictEqual(labels(model), ['src', '  app', '  beta', '  index.ts', '  zeta.ts', 'test', 'package.json']);
        assert.ok(model.remove('src/app'));
        assert.strictEqual(model.get('src/app/main.ts'), undefined);
        assert.ok(!model.remove('src/app'));
    });

    it('plans only changes under loaded folders', () => {
        const model = sample();
        const plan = planChanges(model, [
            { path: 'src/new.ts', type: 'added' },
            { path: 'test/inside.ts', type: 'added' },
            { path: 'src/index.ts', type: 'deleted' },
            { path: 'missing.ts', type: 'deleted' },
            { path: 'package.json', type: 'updated' }
        ], { maxAddsPerFolder: 100 });
        assert.deepStrictEqual(plan.removed, ['src/index.ts']);
        assert.deepStrictEqual(plan.added, [{ path: 'src/new.ts', isDir: undefined }]);
        assert.deepStrictEqual(plan.reload, []);
    });

    it('treats delete + add of the same path (atomic save) as nothing', () => {
        const model = sample();
        const plan = planChanges(model, [
            { path: 'package.json', type: 'deleted' },
            { path: 'package.json', type: 'added' }
        ], { maxAddsPerFolder: 100 });
        assert.deepStrictEqual(plan, { removed: [], added: [], reload: [] });
    });

    it('replaces a file by a folder of the same name', () => {
        const model = sample();
        const plan = planChanges(model, [{ path: 'package.json', type: 'added', isDir: true }], { maxAddsPerFolder: 100 });
        assert.deepStrictEqual(plan.removed, ['package.json']);
        applyPlan(model, plan, new Map());
        assert.ok(model.get('package.json')?.isDir);
    });

    it('reads a folder again when too many files appear at once', () => {
        const model = sample();
        const changes = Array.from({ length: 5 }, (_, i) => ({ path: `src/f${i}.ts`, type: 'added' as const }));
        const plan = planChanges(model, changes, { maxAddsPerFolder: 3 });
        assert.deepStrictEqual(plan.reload, ['src']);
        assert.deepStrictEqual(plan.added, []);
    });

    it('skips excluded names', () => {
        const model = sample();
        const plan = planChanges(model, [{ path: '.DS_Store', type: 'added' }], { maxAddsPerFolder: 3, isExcluded: name => name === '.DS_Store' });
        assert.deepStrictEqual(plan.added, []);
    });

    it('applies a plan with stat results, parents first', () => {
        const model = sample();
        model.setExpanded('src', true);
        const plan = planChanges(model, [
            { path: 'src/app/deep.ts', type: 'added' },
            { path: 'src/lib', type: 'added' },
            { path: 'src/gone.ts', type: 'added' },
            { path: 'test', type: 'deleted' }
        ], { maxAddsPerFolder: 10 });
        const kinds = new Map<string, boolean>([['src/app/deep.ts', false], ['src/lib', true]]);
        assert.ok(applyPlan(model, plan, kinds));
        assert.ok(model.get('src/lib')?.isDir);
        assert.ok(model.get('src/app/deep.ts'));
        assert.strictEqual(model.get('src/gone.ts'), undefined, 'vanished before the stat');
        assert.strictEqual(model.get('test'), undefined);
    });
});
