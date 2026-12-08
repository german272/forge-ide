import * as assert from 'assert';
import * as path from 'path';
import type { GitGraphRow, GitLogPage } from '../../../common/git-advanced-protocol.js';
import { EMPTY_TREE_OID } from '../../../common/log/log-parser.js';
import { GitConsoleLog } from '../console-log.js';
import { GitContent } from '../content.js';
import { GitRepositoryHandle } from '../repository.js';
import { cleanupTemps, commitAll, git, initRepo, setupGitTestEnv, writeFile } from '../test-git-env.js';
import { GitLogOps, LOG_CURSOR_CACHE_SIZE } from './log-ops.js';

describe('GitLogOps (integration with real git)', function (): void {
    this.timeout(30_000);

    let root: string;
    let handle: GitRepositoryHandle;
    let ops: GitLogOps;
    let refsChanged: number;
    const oids: Record<string, string> = {};

    const rev = (name: string): string => git(root, 'rev-parse', name).trim();
    const commitAs = (author: string, message: string): void => {
        git(root, 'add', '-A');
        git(root, '-c', `user.name=${author}`, '-c', `user.email=${author.toLowerCase()}@x.io`, 'commit', '-q', '-m', message);
    };

    before(() => {
        setupGitTestEnv();
        root = initRepo();
        writeFile(root, 'a.txt', 'a\n');
        writeFile(root, 'src/old.ts', 'export const value = 1;\nexport const other = 2;\nexport const third = 3;\n');
        commitAll(root, 'root commit');
        oids.root = rev('HEAD');
        git(root, 'checkout', '-q', '-b', 'feature');
        writeFile(root, 'src/feature.ts', 'feature\n');
        commitAs('Bob', 'Feature one');
        writeFile(root, 'src/feature.ts', 'feature 2\n');
        commitAs('Bob', 'Feature two\n\nWith a body.');
        oids.feature = rev('HEAD');
        git(root, 'checkout', '-q', 'main');
        writeFile(root, 'a.txt', 'a changed\n');
        commitAs('Ann', 'Main change');
        git(root, 'merge', '-q', '--no-ff', '--no-edit', 'feature');
        oids.merge = rev('HEAD');
        git(root, 'mv', 'src/old.ts', 'src/renamed.ts');
        commitAs('Ann', 'Rename old.ts');
        oids.rename = rev('HEAD');
        git(root, 'tag', '-a', 'v1.0', '-m', 'release', oids.merge);
        git(root, 'update-ref', 'refs/remotes/origin/main', oids.merge);
        const gitDir = path.join(root, '.git');
        handle = new GitRepositoryHandle({ root, gitDir, kind: 'main', name: path.basename(root) }, {
            console: new GitConsoleLog(),
            publishStatus: () => undefined,
            refsChanged: () => { refsChanged++; }
        });
        ops = new GitLogOps(handle, new GitContent(handle));
    });
    beforeEach(() => { refsChanged = 0; });
    after(() => {
        handle.dispose();
        cleanupTemps();
    });

    const subjects = (page: GitLogPage): string[] => page.commits.map(c => c.subject);

    it('returns the first page with the graph and the decorations', async () => {
        const page = await ops.getLog({ repo: root });
        assert.deepStrictEqual(subjects(page), ['Rename old.ts', "Merge branch 'feature'", 'Feature two', 'Feature one', 'Main change', 'root commit']);
        assert.strictEqual(page.graph.length, page.commits.length);
        assert.strictEqual(page.nextCursor, undefined);
        assert.strictEqual(page.maxColumns, 2);
        const [head, merge] = page.commits;
        assert.strictEqual(head.isHead, true);
        assert.deepStrictEqual(head.refs, [{ name: 'main', type: 'local', head: true }]);
        assert.deepStrictEqual(merge.refs, [{ name: 'origin/main', type: 'remote' }, { name: 'v1.0', type: 'tag' }]);
        assert.deepStrictEqual(page.commits[2].refs, [{ name: 'feature', type: 'local' }]);
        assert.strictEqual(merge.parents.length, 2);
        assert.strictEqual(head.shortOid, oids.rename.substring(0, 8));
        assert.strictEqual(page.commits[2].author, 'Bob');
        assert.strictEqual(page.commits[2].authorEmail, 'bob@x.io');
        // The merge opens a second lane that converges into the root commit.
        assert.ok(page.graph[1].segments.some(s => s.half === 'bottom' && s.from === 0 && s.to === 1));
        assert.ok(page.graph[5].segments.some(s => s.half === 'top' && s.from === 1 && s.to === 0));
    });

    it('pages through an opaque cursor with the same graph as one page, also after the cursor expired', async () => {
        const whole = await ops.getLog({ repo: root });
        const collect = async (expire: boolean): Promise<{ rows: GitGraphRow[]; subjects: string[]; maxColumns: number }> => {
            const rows: GitGraphRow[] = [];
            const names: string[] = [];
            let cursor: string | undefined;
            let maxColumns = 0;
            do {
                const page: GitLogPage = await ops.getLog({ repo: root, limit: 2, cursor });
                rows.push(...page.graph);
                names.push(...subjects(page));
                maxColumns = Math.max(maxColumns, page.maxColumns);
                cursor = page.nextCursor;
                if (expire && cursor) {
                    // Other views push this cursor out of the LRU.
                    for (let i = 0; i < LOG_CURSOR_CACHE_SIZE + 1; i++) {
                        await ops.getLog({ repo: root, limit: 1, filter: { text: `x${i}` } });
                        await ops.getLog({ repo: root, limit: 1 });
                    }
                }
            } while (cursor);
            return { rows, subjects: names, maxColumns };
        };
        for (const expire of [false, true]) {
            const paged = await collect(expire);
            assert.deepStrictEqual(paged.subjects, subjects(whole), `expire=${expire}`);
            assert.deepStrictEqual(paged.rows, whole.graph, `expire=${expire}`);
            assert.strictEqual(paged.maxColumns, whole.maxColumns);
        }
        // A cursor of another filter is ignored: that is a first page.
        const first = await ops.getLog({ repo: root, limit: 2 });
        const other = await ops.getLog({ repo: root, limit: 2, cursor: first.nextCursor, filter: { refs: ['feature'] } });
        assert.deepStrictEqual(subjects(other), ['Feature two', 'Feature one']);
        assert.deepStrictEqual(subjects(await ops.getLog({ repo: root, cursor: 'garbage' })), subjects(whole));
    });

    it('filters by branch, author, text, path, dates and hash', async () => {
        assert.deepStrictEqual(subjects(await ops.getLog({ repo: root, filter: { refs: ['feature'] } })), ['Feature two', 'Feature one', 'root commit']);
        const byAuthor = await ops.getLog({ repo: root, filter: { author: 'BOB' } });
        assert.deepStrictEqual(subjects(byAuthor), ['Feature two', 'Feature one']);
        assert.ok(byAuthor.graph.every(row => row.column === 0 && row.segments.length === 0), 'filtered views are flat');
        assert.deepStrictEqual(subjects(await ops.getLog({ repo: root, filter: { author: 'b.b' } })), [], 'fixed string, not a regex');
        assert.deepStrictEqual(subjects(await ops.getLog({ repo: root, filter: { text: 'feature T' } })), ['Feature two']);
        assert.deepStrictEqual(subjects(await ops.getLog({ repo: root, filter: { text: 'body', author: 'ann' } })), []);
        const byPath = await ops.getLog({ repo: root, filter: { paths: ['src/feature.ts'] } });
        assert.deepStrictEqual(subjects(byPath), ['Feature two', 'Feature one']);
        assert.ok(byPath.graph[0].segments.some(s => s.half === 'bottom'), 'path views keep the (rewritten) graph');
        assert.deepStrictEqual(subjects(await ops.getLog({ repo: root, filter: { since: Date.now() + 3_600_000 } })), []);
        assert.strictEqual((await ops.getLog({ repo: root, filter: { until: Date.now() + 3_600_000 } })).commits.length, 6);
        const byHash = await ops.getLog({ repo: root, filter: { hash: oids.feature.substring(0, 7) } });
        assert.deepStrictEqual(subjects(byHash), ['Feature two']);
        assert.deepStrictEqual(byHash.commits[0].refs, [{ name: 'feature', type: 'local' }]);
        assert.deepStrictEqual(subjects(await ops.getLog({ repo: root, filter: { hash: 'deadbeef' } })), []);
        assert.deepStrictEqual(subjects(await ops.getLog({ repo: root, filter: { refs: ['no-such-branch'] } })), []);
        assert.deepStrictEqual(subjects(await ops.getLog({ repo: root, filter: { refs: ['--all'] } })), [], 'refs cannot inject options');
    });

    it('returns commit details against the first parent, root commits against the empty tree', async () => {
        const merge = await ops.getCommitDetails(oids.merge);
        assert.strictEqual(merge.parents.length, 2);
        assert.deepStrictEqual(merge.changes.map(c => `${c.kind} ${c.path}`), ['added src/feature.ts']);
        assert.strictEqual(merge.committer, 'Forge Test');
        const feature = await ops.getCommitDetails(oids.feature);
        assert.strictEqual(feature.message, 'Feature two\n\nWith a body.');
        assert.strictEqual(feature.author, 'Bob');
        const rename = await ops.getCommitDetails(oids.rename);
        assert.deepStrictEqual(rename.changes.map(c => [c.kind, c.path, c.origPath]), [['renamed', 'src/renamed.ts', 'src/old.ts']]);
        const rootCommit = await ops.getCommitDetails(oids.root);
        assert.deepStrictEqual(rootCommit.parents, []);
        assert.deepStrictEqual(rootCommit.changes.map(c => `${c.kind} ${c.path}`), ['added a.txt', 'added src/old.ts']);
        await assert.rejects(ops.getCommitDetails('0123456789abcdef0123456789abcdef01234567'));
        await assert.rejects(ops.getCommitDetails('--help'));
    });

    it('lists the branches and tags containing a commit, and the authors', async () => {
        const refs = await ops.getContainingRefs(oids.feature);
        assert.deepStrictEqual(refs, { branches: ['feature', 'main', 'origin/main'], tags: ['v1.0'], truncated: false });
        const latest = await ops.getContainingRefs(oids.rename);
        assert.deepStrictEqual(latest, { branches: ['main'], tags: [], truncated: false });
        const authors = await ops.getAuthors();
        assert.deepStrictEqual(authors.map(a => a.name).sort(), ['Ann', 'Bob', 'Forge Test']);
        assert.ok(authors.some(a => a.email === 'bob@x.io'));
    });

    it('lists changes between revisions and against the working tree', async () => {
        const between = await ops.getChanges(oids.root, oids.feature);
        assert.deepStrictEqual(between.map(c => `${c.kind} ${c.path}`), ['added src/feature.ts']);
        writeFile(root, 'a.txt', 'dirty\n');
        try {
            const working = await ops.getChanges(oids.feature, 'working');
            assert.deepStrictEqual(working.map(c => `${c.kind} ${c.path}`).sort(), ['modified a.txt', 'renamed src/renamed.ts']);
            const fromEmpty = await ops.getChanges(EMPTY_TREE_OID, oids.root);
            assert.strictEqual(fromEmpty.length, 2);
        } finally {
            git(root, 'checkout', '-q', '--', 'a.txt');
        }
    });

    it('creates lightweight and annotated tags and reports refs changes', async () => {
        const light = await ops.createTag('light', oids.feature);
        assert.ok(light.ok, light.error);
        assert.strictEqual(rev('light'), oids.feature);
        const annotated = await ops.createTag('v2.0', oids.rename, 'Second release');
        assert.ok(annotated.ok, annotated.error);
        assert.strictEqual(git(root, 'cat-file', '-t', 'v2.0').trim(), 'tag');
        assert.strictEqual(rev('v2.0^{commit}'), oids.rename);
        assert.strictEqual(refsChanged, 2);
        const duplicate = await ops.createTag('light', oids.root);
        assert.strictEqual(duplicate.ok, false);
        assert.match(duplicate.error ?? '', /already exists/);
        assert.strictEqual((await ops.createTag('-f', oids.root)).ok, false);
        const page = await ops.getLog({ repo: root });
        assert.deepStrictEqual(page.commits[0].refs.map(r => r.name), ['main', 'v2.0']);
    });

    it('returns an empty Log for a repository without commits', async () => {
        const empty = initRepo();
        const emptyHandle = new GitRepositoryHandle({ root: empty, gitDir: path.join(empty, '.git'), kind: 'main', name: 'empty' }, {
            console: new GitConsoleLog(), publishStatus: () => undefined, refsChanged: () => undefined
        });
        try {
            const page = await new GitLogOps(emptyHandle, new GitContent(emptyHandle)).getLog({ repo: empty });
            assert.deepStrictEqual(page, { commits: [], graph: [], maxColumns: 0 });
        } finally {
            emptyHandle.dispose();
        }
    });
});
