import * as assert from 'assert';
import type { GitChange, GitChangeKind, GitChangelistsData, GitStatus } from '../../common/git-protocol.js';
import { activateChangelist, assignmentIndex, normalizeChangelists, uniqueListName } from './changelist-ops.js';
import { collectCommitFiles } from './commit-files.js';
import { buildCommitRequests } from './commit-request.js';
import type { FileInclusion } from './commit-selection-model.js';
import {
    aggregateCheck, buildCommitRows, CommitTreeFile, CommitTreeList, genitiveRu, pluralRu, summaryText, UNVERSIONED_LIST_ID
} from './commit-tree.js';

function file(path: string, kind: GitChangeKind = 'modified', listId = 'default', repo = '/p'): CommitTreeFile {
    return { path, repo, repoName: repo.substring(repo.lastIndexOf('/') + 1), relPath: path.substring(repo.length + 1), kind, xy: '.M', listId };
}

const LISTS: CommitTreeList[] = [
    { id: 'default', name: 'Changes', active: true },
    { id: 'other', name: 'Refactor logging', active: false }
];

function inclusionOf(map: Record<string, FileInclusion>): (path: string) => FileInclusion {
    return path => map[path] ?? 'none';
}

describe('commit tree', () => {

    it('lists changelists (also empty ones), their files sorted by name, and Unversioned Files last', () => {
        const rows = buildCommitRows(LISTS, [
            file('/p/src/user.ts'),
            file('/p/src/app.ts'),
            file('/p/notes.md', 'untracked', UNVERSIONED_LIST_ID)
        ], { groupByDirectory: false, collapsed: new Set(), inclusion: inclusionOf({ '/p/src/user.ts': 'all' }), projectRoot: '/p' });
        assert.deepStrictEqual(rows.map(row => [row.type, row.label, row.description, row.depth, row.check]), [
            ['changelist', 'Changes', '2 файла · активный', 0, 'mixed'],
            ['file', 'app.ts', 'src', 1, 'false'],
            ['file', 'user.ts', 'src', 1, 'true'],
            ['changelist', 'Refactor logging', '0 файлов', 0, 'false'],
            ['unversioned', 'Unversioned Files', '1 файл', 0, 'false'],
            ['file', 'notes.md', '', 1, 'false']
        ]);
    });

    it('groups by directory with compacted folder chains and hides collapsed children', () => {
        const files = [file('/p/src/modules/user/a.ts'), file('/p/src/modules/user/b.ts'), file('/p/README.md')];
        const options = { groupByDirectory: true, collapsed: new Set<string>(), inclusion: inclusionOf({}), projectRoot: '/p' };
        const rows = buildCommitRows([LISTS[0]], files, options);
        assert.deepStrictEqual(rows.map(row => [row.type, row.label, row.depth]), [
            ['changelist', 'Changes', 0],
            ['folder', 'src/modules/user', 1],
            ['file', 'a.ts', 2],
            ['file', 'b.ts', 2],
            ['file', 'README.md', 1]
        ]);
        const folder = rows[1];
        assert.deepStrictEqual(folder.files, ['/p/src/modules/user/a.ts', '/p/src/modules/user/b.ts']);
        const collapsed = buildCommitRows([LISTS[0]], files, { ...options, collapsed: new Set([folder.id]) });
        assert.deepStrictEqual(collapsed.map(row => row.label), ['Changes', 'src/modules/user', 'README.md']);
        assert.strictEqual(collapsed[1].expanded, false);
    });

    it('adds repository rows when files come from several repositories', () => {
        const rows = buildCommitRows([LISTS[0]], [file('/p/a.ts'), file('/p/lib/b.ts', 'added', 'default', '/p/lib')],
            { groupByDirectory: false, collapsed: new Set(), inclusion: inclusionOf({}), projectRoot: '/p' });
        assert.deepStrictEqual(rows.map(row => [row.type, row.label, row.depth]), [
            ['changelist', 'Changes', 0],
            ['repo', 'p', 1],
            ['file', 'a.ts', 2],
            ['repo', 'lib', 1],
            ['file', 'b.ts', 2]
        ]);
    });

    it('puts files of unknown lists into the active one', () => {
        const rows = buildCommitRows(LISTS, [file('/p/a.ts', 'modified', 'gone')],
            { groupByDirectory: false, collapsed: new Set(), inclusion: inclusionOf({}) });
        assert.strictEqual(rows[1].label, 'a.ts');
        assert.strictEqual(rows[1].listId, 'default');
    });

    it('aggregates tri-state checkboxes', () => {
        assert.strictEqual(aggregateCheck([], inclusionOf({})), 'false');
        assert.strictEqual(aggregateCheck(['/a', '/b'], inclusionOf({ '/a': 'all', '/b': 'all' })), 'true');
        assert.strictEqual(aggregateCheck(['/a', '/b'], inclusionOf({ '/a': 'all' })), 'mixed');
        assert.strictEqual(aggregateCheck(['/a'], inclusionOf({ '/a': 'partial' })), 'mixed');
    });

    it('writes the summary line in Russian', () => {
        assert.strictEqual(summaryText(3, 4, { included: 7, total: 9 }), '3 из 4 файлов · 7 из 9 хунков');
        assert.strictEqual(summaryText(1, 1), '1 из 1 файла');
        assert.strictEqual(summaryText(0, 21, { included: 0, total: 0 }), '0 из 21 файла');
        assert.strictEqual(pluralRu(2, 'файл', 'файла', 'файлов'), 'файла');
        assert.strictEqual(pluralRu(11, 'файл', 'файла', 'файлов'), 'файлов');
        assert.strictEqual(genitiveRu(11, 'файла', 'файлов'), 'файлов');
    });
});

function change(path: string, kind: GitChangeKind, origPath?: string): GitChange {
    return { path, kind, xy: kind === 'untracked' ? '??' : '.M', staged: false, unstaged: true, ...(origPath ? { origPath } : {}) };
}

function status(repo: string, changes: GitChange[]): GitStatus {
    return { repo, branch: { head: 'main', oid: 'abc', detached: false, ahead: 0, behind: 0 }, changes, ignored: [], truncated: false, generation: 1, computedAt: 0 };
}

const DATA: GitChangelistsData = {
    version: 1,
    lists: [{ id: 'default', name: 'Changes', files: [] }, { id: 'other', name: 'Other', files: ['/p/b.ts'] }],
    activeId: 'default',
    messageHistory: []
};

describe('commit files and requests', () => {

    it('collects changes with their changelist, untracked ones as unversioned, nested repositories separately', () => {
        const files = collectCommitFiles('/p', [
            { root: '/p', name: 'p', status: status('/p', [change('a.ts', 'modified'), change('b.ts', 'modified'), change('n.txt', 'untracked'), change('lib/', 'untracked')]) },
            { root: '/p/lib', name: 'lib', status: status('/p/lib', [change('x.ts', 'deleted')]) }
        ], DATA);
        assert.deepStrictEqual(files.map(item => [item.path, item.listId, item.relPath]), [
            ['/p/a.ts', 'default', 'a.ts'],
            ['/p/b.ts', 'other', 'b.ts'],
            ['/p/n.txt', UNVERSIONED_LIST_ID, 'n.txt'],
            ['/p/lib/x.ts', 'default', 'x.ts']
        ]);
    });

    it('only shows changes inside the project when the project is a sub-folder of the repository', () => {
        const files = collectCommitFiles('/repo/app', [
            { root: '/repo', name: 'repo', status: status('/repo', [change('app/a.ts', 'modified'), change('other/b.ts', 'modified')]) }
        ], DATA);
        assert.deepStrictEqual(files.map(item => item.path), ['/repo/app/a.ts']);
    });

    it('builds one request per repository with whole files and partial hunks', () => {
        const requests = buildCommitRequests([
            { path: '/p/a.ts', repo: '/p', relPath: 'a.ts', kind: 'modified' },
            { path: '/p/new.ts', repo: '/p', relPath: 'new.ts', kind: 'renamed', origPath: 'old.ts' },
            { path: '/p/skip.ts', repo: '/p', relPath: 'skip.ts', kind: 'modified' },
            { path: '/p/lib/x.ts', repo: '/p/lib', relPath: 'x.ts', kind: 'modified' }
        ], path => path === '/p/a.ts' ? ['h1'] : path === '/p/skip.ts' ? 'none' : 'all', { message: 'msg', amend: false, runHooks: true });
        assert.deepStrictEqual(requests, [
            { repo: '/p', message: 'msg', amend: false, runHooks: true, files: [{ path: 'a.ts', hunks: ['h1'] }, { path: 'new.ts', origPath: 'old.ts' }] },
            { repo: '/p/lib', message: 'msg', amend: false, runHooks: true, files: [{ path: 'x.ts' }] }
        ]);
    });
});

describe('changelist frontend ops', () => {

    it('repairs invalid data and indexes assignments', () => {
        assert.strictEqual(normalizeChangelists(undefined).lists[0].id, 'default');
        assert.strictEqual(normalizeChangelists({ version: 2 }).activeId, 'default');
        assert.strictEqual(assignmentIndex(DATA).get('/p/b.ts'), 'other');
    });

    it('pins implicit files to the old active list when another list becomes active', () => {
        const next = activateChangelist(DATA, 'other', ['/p/a.ts']);
        assert.strictEqual(next.activeId, 'other');
        assert.deepStrictEqual(next.lists[0].files, ['/p/a.ts']);
        assert.strictEqual(activateChangelist(DATA, 'default', ['/p/a.ts']), DATA);
    });

    it('finds unique names', () => {
        assert.strictEqual(uniqueListName(DATA, 'New'), 'New');
        assert.strictEqual(uniqueListName(DATA, 'changes'), 'changes (2)');
    });
});
