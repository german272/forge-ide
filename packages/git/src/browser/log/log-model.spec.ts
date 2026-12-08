import * as assert from 'assert';
import type { GitLogCommit, GitLogPage } from '../../common/git-advanced-protocol.js';
import { EMPTY_FILTER_STATE, LogListModel, formatLogDate, isFiltered, looksLikeHash, toLogFilter } from './log-model.js';

function commit(oid: string): GitLogCommit {
    return { oid, shortOid: oid.substring(0, 8), parents: [], subject: oid, author: 'a', authorEmail: 'a@x', date: 0, refs: [] };
}

function page(oids: string[], nextCursor?: string): GitLogPage {
    return {
        commits: oids.map(commit),
        graph: oids.map((_, i) => ({ column: 0, color: i, segments: [] })),
        maxColumns: 1,
        ...(nextCursor ? { nextCursor } : {})
    };
}

describe('Log list model', () => {

    it('appends pages, skipping duplicates, and tracks the cursor', () => {
        const model = new LogListModel();
        model.reset(page(['a1', 'b2', 'c3'], 'next'));
        assert.strictEqual(model.count, 3);
        assert.ok(model.hasMore);
        model.append(page(['c3', 'd4']));
        assert.deepStrictEqual(model.commits.map(c => c.oid), ['a1', 'b2', 'c3', 'd4']);
        assert.strictEqual(model.graph.length, 4);
        assert.ok(!model.hasMore);
        assert.strictEqual(model.indexOf('d4'), 3);
    });

    it('selects with replace, toggle and range; lists the selection newest first', () => {
        const model = new LogListModel();
        model.reset(page(['a', 'b', 'c', 'd', 'e']));
        model.select(1);
        assert.deepStrictEqual(model.selectedOids(), ['b']);
        assert.strictEqual(model.detailsCommit?.oid, 'b');
        model.select(3, 'range');
        assert.deepStrictEqual(model.selectedOids(), ['b', 'c', 'd']);
        assert.strictEqual(model.detailsCommit, undefined, 'no details for several commits');
        model.select(0, 'toggle');
        assert.deepStrictEqual(model.selectedOids(), ['a', 'b', 'c', 'd']);
        model.select(2, 'toggle');
        assert.deepStrictEqual(model.selectedOids(), ['a', 'b', 'd']);
        model.select(4, 'range');
        assert.deepStrictEqual(model.selectedOids(), ['c', 'd', 'e'], 'range from the last toggled row');
        model.selectAll();
        assert.strictEqual(model.selectionSize, 5);
    });

    it('moves the focus with the keyboard, extending with Shift', () => {
        const model = new LogListModel();
        model.reset(page(['a', 'b', 'c', 'd']));
        assert.strictEqual(model.move(1, false), 0, 'first press selects the first row');
        assert.strictEqual(model.move(1, false), 1);
        assert.strictEqual(model.move(1, true), 2);
        assert.deepStrictEqual(model.selectedOids(), ['b', 'c']);
        assert.strictEqual(model.move(100, false), 3);
        assert.strictEqual(model.move(-100, false), 0);
        assert.deepStrictEqual(model.selectedOids(), ['a']);
        assert.strictEqual(new LogListModel().move(1, false), -1);
    });

    it('keeps the selection across a reload when the commits are still listed', () => {
        const model = new LogListModel();
        model.reset(page(['a', 'b', 'c']));
        model.select(1);
        model.select(2, 'toggle');
        model.reset(page(['new', 'a', 'b', 'c']));
        assert.deepStrictEqual(model.selectedOids(), ['b', 'c']);
        assert.strictEqual(model.focusIndex, 3);
        model.reset(page(['x', 'b']));
        assert.deepStrictEqual(model.selectedOids(), ['b']);
        assert.strictEqual(model.focus, undefined);
    });

    it('finds commits by full id or prefix', () => {
        const model = new LogListModel();
        model.reset(page(['abcdef01', 'abcd9999', '12345678']));
        assert.strictEqual(model.find('12345678'), 2);
        assert.strictEqual(model.find('1234'), 2);
        assert.strictEqual(model.find('ABCD9'), 1);
        assert.strictEqual(model.find('123'), -1);
        assert.strictEqual(model.find('ffff'), -1);
    });
});

describe('Log filter bar', () => {

    it('maps the bar to a backend filter', () => {
        const now = Date.UTC(2026, 11, 7);
        assert.deepStrictEqual(toLogFilter(EMPTY_FILTER_STATE, now), {});
        assert.ok(!isFiltered(EMPTY_FILTER_STATE));
        const state = { branch: 'main', author: ' ann ', date: '7d' as const, paths: 'src, docs/a.md ,', search: ' fix ' };
        assert.ok(isFiltered(state));
        assert.deepStrictEqual(toLogFilter(state, now), {
            refs: ['main'], author: 'ann', since: now - 7 * 24 * 3600 * 1000, paths: ['src', 'docs/a.md'], text: 'fix'
        });
        assert.deepStrictEqual(toLogFilter({ ...state, search: 'abcdef1' }, now, true), { hash: 'abcdef1' });
        assert.ok(looksLikeHash('abcdef1'));
        assert.ok(!looksLikeHash('abcde'));
        assert.ok(!looksLikeHash('fix bug'));
    });

    it('formats dates like WebStorm: Today, Yesterday, then the date', () => {
        const now = new Date(2026, 11, 7, 15, 0).getTime();
        assert.strictEqual(formatLogDate(new Date(2026, 11, 7, 9, 5).getTime(), now), 'Today 09:05');
        assert.strictEqual(formatLogDate(new Date(2026, 11, 6, 23, 59).getTime(), now), 'Yesterday 23:59');
        assert.strictEqual(formatLogDate(new Date(2026, 10, 30, 8, 0).getTime(), now), '30 Nov 2026 08:00');
    });
});
