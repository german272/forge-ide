import * as assert from 'assert';
import type { GitBlameCommit, GitFileHistoryEntry } from '../../common/git-advanced-protocol.js';
import {
    EMPTY_TREE_OID, ageLevels, annotationBlocks, annotationChars, baseName, commitHoverMarkdown, escapeHtml, escapeMarkdown,
    formatDate, historyDiffArgs, historyEntryArgs, lineNumberChars, lineNumberHtml
} from './annotate-model.js';

function commit(oid: string, author: string, date: number, uncommitted = false): GitBlameCommit {
    return { oid, shortOid: oid.substring(0, 7), author, authorEmail: `${author}@x`, date, subject: `subject of ${oid}`, uncommitted };
}

describe('annotate-model', () => {

    it('groups consecutive lines of one commit into blocks', () => {
        assert.deepStrictEqual(annotationBlocks([0, 0, 1, 0, 2, 2]), [
            { startLine: 1, endLine: 2, commit: 0 },
            { startLine: 3, endLine: 3, commit: 1 },
            { startLine: 4, endLine: 4, commit: 0 },
            { startLine: 5, endLine: 6, commit: 2 }
        ]);
        assert.deepStrictEqual(annotationBlocks([]), []);
        // Cut at the editor's line count (the model shrank since the blame).
        assert.deepStrictEqual(annotationBlocks([0, 0, 1], 2), [{ startLine: 1, endLine: 2, commit: 0 }]);
    });

    it('age levels: newer commits get higher levels, uncommitted -1', () => {
        const commits = [commit('a', 'A', 300), commit('b', 'B', 100), commit('0', 'x', 999, true), commit('c', 'C', 200), commit('d', 'D', 300)];
        assert.deepStrictEqual(ageLevels(commits, 5), [4, 0, -1, 2, 4]);
        assert.deepStrictEqual(ageLevels([commit('a', 'A', 1)], 5), [2]);
        assert.deepStrictEqual(ageLevels([], 5), []);
    });

    it('column widths', () => {
        assert.strictEqual(annotationChars([commit('a', 'Al', 1)]), 4 + 1 + 10 + 2);
        assert.strictEqual(annotationChars([commit('a', 'A very long author name indeed', 1), commit('0', 'Not Committed Yet x', 1, true)]), 18 + 13);
        assert.strictEqual(lineNumberChars(17, 9), 17 + 2 + 1);
        assert.strictEqual(lineNumberChars(17, 12345), 17 + 5 + 1);
    });

    it('formats dates and escapes text', () => {
        assert.strictEqual(formatDate(new Date(2024, 0, 5, 13, 0).getTime()), '2024-01-05');
        assert.strictEqual(escapeHtml('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
        assert.strictEqual(escapeMarkdown('*a_b* [c](d) #1'), '\\*a\\_b\\* \\[c\\]\\(d\\) \\#1');
    });

    it('line number html: label only on the first line of a block, escaped', () => {
        const c = commit('abc', '<Eve>', new Date(2024, 1, 2).getTime());
        const first = lineNumberHtml(12, c, true);
        assert.ok(first.includes('&lt;Eve&gt;'));
        assert.ok(first.includes('2024-02-02'));
        assert.ok(first.endsWith('<span class="forge-annotate-number">12</span>'));
        assert.strictEqual(lineNumberHtml(13, c, false), '<span class="forge-annotate-text"></span><span class="forge-annotate-number">13</span>');
        assert.strictEqual(lineNumberHtml(1, commit('0', 'x', 1, true), true), '<span class="forge-annotate-text"></span><span class="forge-annotate-number">1</span>');
        assert.strictEqual(lineNumberHtml(1, undefined, true), '<span class="forge-annotate-text"></span><span class="forge-annotate-number">1</span>');
    });

    it('hover markdown', () => {
        const hover = commitHoverMarkdown(commit('abcdef123', 'Bob', 0));
        assert.ok(hover.startsWith('**abcdef1** Bob \\<Bob@x\\>'));
        assert.ok(hover.includes('subject of abcdef123'));
        assert.strictEqual(commitHoverMarkdown(commit('0', 'x', 0, true)), '*Not Committed Yet*');
    });

    it('history entry args and diff args', () => {
        const entry: GitFileHistoryEntry = {
            commit: { oid: 'c2', shortOid: 'c2', parents: ['c1', 'm'], subject: 's', author: 'a', authorEmail: 'e', date: 1, refs: [] },
            path: 'src/b.ts', origPath: 'a.ts', kind: 'renamed'
        };
        const args = historyEntryArgs('/r', entry);
        assert.deepStrictEqual(args, { repo: '/r', oid: 'c2', path: 'src/b.ts', parent: 'c1', origPath: 'a.ts' });
        assert.deepStrictEqual(historyDiffArgs(args), { repo: '/r', path: 'src/b.ts', origPath: 'a.ts', left: 'c1', right: 'c2' });
        const root = historyEntryArgs('/r', { commit: { ...entry.commit, parents: [] }, path: 'a.ts', kind: 'added' });
        assert.deepStrictEqual(historyDiffArgs(root), { repo: '/r', path: 'a.ts', left: EMPTY_TREE_OID, right: 'c2' });
        assert.strictEqual(baseName('src/b.ts'), 'b.ts');
        assert.strictEqual(baseName('b.ts'), 'b.ts');
    });
});
