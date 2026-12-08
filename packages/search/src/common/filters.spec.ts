import * as assert from 'assert';
import { parseFileMask } from './file-mask.js';
import { DEFAULT_QUERY, parseStoredQuery, queryTitle, sameSearch, searchFilters } from './find-query.js';
import { globToRegExp, passesFilters } from './glob.js';
import { clampBounds, defaultPopupBounds, MIN_POPUP_WIDTH, parseBounds } from './popup-geometry.js';
import { QueryHistory } from './query-history.js';

describe('file mask', () => {
    it('splits includes and !excludes', () => {
        assert.deepStrictEqual(parseFileMask('*.ts, *.css; !*.spec.ts , '), { include: ['*.ts', '*.css'], exclude: ['*.spec.ts'] });
    });

    it('keeps commas inside braces', () => {
        assert.deepStrictEqual(parseFileMask('*.{ts,tsx}'), { include: ['*.{ts,tsx}'], exclude: [] });
    });
});

describe('glob', () => {
    const test = (glob: string, path: string) => globToRegExp(glob).test(path);

    it('matches at any depth unless rooted', () => {
        assert.ok(test('*.ts', 'a.ts'));
        assert.ok(test('*.ts', 'src/deep/a.ts'));
        assert.ok(!test('*.ts', 'a.tsx'));
        assert.ok(test('/src/*.ts', 'src/a.ts'));
        assert.ok(!test('/src/*.ts', 'lib/src/a.ts'));
    });

    it('matches everything below a matching folder', () => {
        assert.ok(test('**/node_modules', 'node_modules/x/index.js'));
        assert.ok(test('node_modules', 'pkg/node_modules/x.js'));
        assert.ok(test('test/', 'pkg/test/a.ts'));
        assert.ok(!test('test/', 'pkg/testing/a.ts'));
    });

    it('supports braces, ? and classes', () => {
        assert.ok(test('*.{ts,tsx}', 'a.tsx'));
        assert.ok(test('file?.[jt]s', 'file1.js'));
        assert.ok(!test('file?.[jt]s', 'file1.cs'));
    });

    it('applies include and exclude together', () => {
        const include = [globToRegExp('*.ts')];
        const exclude = [globToRegExp('*.spec.ts')];
        assert.ok(passesFilters('src/a.ts', include, exclude));
        assert.ok(!passesFilters('src/a.spec.ts', include, exclude));
        assert.ok(!passesFilters('src/a.js', include, exclude));
        assert.ok(passesFilters('anything', [], []));
    });
});

describe('query model', () => {
    const settings = { exclusionGlobs: ['**/.git'], excludedFolders: ['**/node_modules', '**/dist'] };

    it('combines mask, exclusions and the tests scope', () => {
        const filters = searchFilters({ ...DEFAULT_QUERY, maskEnabled: true, mask: '*.ts, !*.d.ts', scopeKind: 'scope', namedScope: 'projectFilesNoTests' }, settings);
        assert.deepStrictEqual(filters.include, ['*.ts']);
        assert.ok(filters.exclude.includes('*.d.ts'));
        assert.ok(filters.exclude.includes('**/node_modules'));
        assert.ok(filters.exclude.includes('*.spec.*'));
        assert.strictEqual(filters.includeIgnored, false);
    });

    it('searching in excluded files drops the exclusions', () => {
        const filters = searchFilters({ ...DEFAULT_QUERY, includeExcluded: true }, settings);
        assert.deepStrictEqual(filters.exclude, []);
        assert.strictEqual(filters.includeIgnored, true);
    });

    it('ignores the mask text while the mask is off', () => {
        assert.deepStrictEqual(searchFilters({ ...DEFAULT_QUERY, mask: '*.css' }, settings).include, []);
        assert.ok(sameSearch({ ...DEFAULT_QUERY, mask: '*.css' }, DEFAULT_QUERY));
        assert.ok(!sameSearch({ ...DEFAULT_QUERY, regex: true }, DEFAULT_QUERY));
    });

    it('restores stored options with defaults for broken fields', () => {
        const restored = parseStoredQuery(JSON.stringify({ text: 'x', regex: true, scopeKind: 'nope', mask: 3 }));
        assert.strictEqual(restored.text, '');
        assert.strictEqual(restored.regex, true);
        assert.strictEqual(restored.scopeKind, 'project');
        assert.strictEqual(restored.mask, DEFAULT_QUERY.mask);
        assert.deepStrictEqual(parseStoredQuery('{'), DEFAULT_QUERY);
    });

    it('titles tabs', () => {
        assert.strictEqual(queryTitle({ ...DEFAULT_QUERY, text: 'foo' }), `'foo' in Project`);
        assert.strictEqual(queryTitle({ ...DEFAULT_QUERY, text: 'a', scopeKind: 'scope' }, 'b'), `'a' → 'b' in Open Files`);
    });
});

describe('query history', () => {
    it('keeps the latest first, unique and capped', () => {
        const history = new QueryHistory([], 3);
        ['a', 'b', 'a', 'c', 'd', ''].forEach(entry => history.add(entry));
        assert.deepStrictEqual(history.items, ['d', 'c', 'a']);
        assert.strictEqual(history.latest, 'd');
    });

    it('parses stored history defensively', () => {
        assert.deepStrictEqual(QueryHistory.parse('["x", 1, "x", "y"]').items, ['x', 'y']);
        assert.deepStrictEqual(QueryHistory.parse('not json').items, []);
        assert.deepStrictEqual(QueryHistory.parse(undefined).items, []);
    });
});

describe('popup geometry', () => {
    it('defaults to a centered popup inside the window', () => {
        const bounds = defaultPopupBounds({ width: 1400, height: 900 });
        assert.strictEqual(bounds.left, (1400 - bounds.width) / 2);
        assert.ok(bounds.top + bounds.height <= 900);
    });

    it('clamps position and size', () => {
        assert.deepStrictEqual(clampBounds({ left: -50, top: 800, width: 100, height: 400 }, { width: 1000, height: 900 }),
            { left: 0, top: 500, width: MIN_POPUP_WIDTH, height: 400 });
    });

    it('parses stored bounds', () => {
        assert.deepStrictEqual(parseBounds('{"left":1,"top":2,"width":3,"height":4}'), { left: 1, top: 2, width: 3, height: 4 });
        assert.strictEqual(parseBounds('{"left":"1"}'), undefined);
    });
});
