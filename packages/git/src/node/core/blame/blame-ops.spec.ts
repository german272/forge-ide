import { execFileSync } from 'child_process';
import * as assert from 'assert';
import { GitService } from '../git-service.js';
import { cleanupTemps, git, initRepo, setupGitTestEnv, tempDir, writeFile } from '../test-git-env.js';

function commitAs(root: string, author: string, message: string, time: number): void {
    git(root, 'add', '-A');
    execFileSync('git', ['commit', '-q', '-m', message], {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
            ...process.env, LC_ALL: 'C', GIT_AUTHOR_NAME: author, GIT_AUTHOR_EMAIL: `${author.toLowerCase()}@x`,
            GIT_AUTHOR_DATE: `${time} +0000`, GIT_COMMITTER_DATE: `${time} +0000`
        }
    });
}

describe('GitBlameOps (integration with real git)', function (): void {
    this.timeout(20_000);

    let service: GitService;

    before(() => setupGitTestEnv());
    beforeEach(() => {
        service = new GitService({ forgeHome: tempDir('forge-home-'), watch: false });
    });
    afterEach(() => service.dispose());
    after(() => cleanupTemps());

    it('blames committed lines, dirty editor text and untracked files', async () => {
        const root = initRepo();
        writeFile(root, 'a.txt', 'one\ntwo\nthree\n');
        commitAs(root, 'Alice', 'first', 1_700_000_000);
        writeFile(root, 'a.txt', 'one\nTWO\nthree\nfour\n');
        commitAs(root, 'Bob', 'second', 1_700_000_100);
        await service.openProject(root);

        const blame = await service.blame({ repo: root, path: 'a.txt' });
        const authors = blame.lines.map(index => blame.commits[index].author);
        assert.deepStrictEqual(authors, ['Alice', 'Bob', 'Alice', 'Bob']);
        const bob = blame.commits[blame.lines[1]];
        assert.strictEqual(bob.subject, 'second');
        assert.strictEqual(bob.date, 1_700_000_100_000);
        assert.strictEqual(bob.authorEmail, 'bob@x');
        assert.strictEqual(bob.uncommitted, false);
        assert.strictEqual(blame.commits.length, 2);

        // Unsaved editor text: an inserted line is uncommitted, the rest keeps its commits.
        const dirty = await service.blame({ repo: root, path: 'a.txt', text: 'zero\none\nTWO\nthree\nfour\n' });
        assert.deepStrictEqual(dirty.lines.map(index => dirty.commits[index].uncommitted ? '-' : dirty.commits[index].author),
            ['-', 'Alice', 'Bob', 'Alice', 'Bob']);
        assert.strictEqual(dirty.commits[dirty.lines[0]].author, 'Not Committed Yet');
        // Same text again: served from the cache, same result.
        assert.deepStrictEqual(await service.blame({ repo: root, path: 'a.txt', text: 'zero\none\nTWO\nthree\nfour\n' }), dirty);

        // At a revision.
        const first = await service.blame({ repo: root, path: 'a.txt', ref: 'HEAD~1' });
        assert.deepStrictEqual(first.lines.map(index => first.commits[index].author), ['Alice', 'Alice', 'Alice']);

        // Untracked: every line uncommitted instead of an error.
        writeFile(root, 'new.txt', 'x\ny\n');
        const untracked = await service.blame({ repo: root, path: 'new.txt' });
        assert.deepStrictEqual(untracked.lines, [0, 0]);
        assert.ok(untracked.commits[0].uncommitted);
        const untrackedText = await service.blame({ repo: root, path: 'new.txt', text: 'x\ny\nz' });
        assert.deepStrictEqual(untrackedText.lines, [0, 0, 0]);

        await assert.rejects(service.blame({ repo: root, path: '../outside.txt' }));
    });

    it('blames in a repository without commits', async () => {
        const root = initRepo();
        writeFile(root, 'a.txt', 'a\n');
        await service.openProject(root);
        const blame = await service.blame({ repo: root, path: 'a.txt', text: 'a\nb\n' });
        assert.deepStrictEqual(blame.lines, [0, 0]);
        assert.deepStrictEqual(await service.getFileHistory({ repo: root, path: 'a.txt' }), { entries: [] });
    });

    it('file history follows renames and pages', async () => {
        const root = initRepo();
        writeFile(root, 'a.txt', '1\n2\n3\n4\n5\n6\n7\n8\n');
        commitAs(root, 'Alice', 'first', 1_700_000_000);
        writeFile(root, 'a.txt', '1\n2\n3\n4\n5\n6\n7\n8\n9\n');
        writeFile(root, 'other.txt', 'other\n');
        commitAs(root, 'Bob', 'second', 1_700_000_100);
        writeFile(root, 'other.txt', 'other 2\n');
        commitAs(root, 'Bob', 'unrelated', 1_700_000_150);
        git(root, 'mv', 'a.txt', 'b.txt');
        commitAs(root, 'Carol', 'rename', 1_700_000_200);
        writeFile(root, 'b.txt', '1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n');
        commitAs(root, 'Dave', 'fourth', 1_700_000_300);
        await service.openProject(root);

        const page = await service.getFileHistory({ repo: root, path: 'b.txt' });
        assert.strictEqual(page.nextCursor, undefined);
        assert.deepStrictEqual(page.entries.map(e => [e.commit.subject, e.commit.author, e.kind, e.path, e.origPath]), [
            ['fourth', 'Dave', 'modified', 'b.txt', undefined],
            ['rename', 'Carol', 'renamed', 'b.txt', 'a.txt'],
            ['second', 'Bob', 'modified', 'a.txt', undefined],
            ['first', 'Alice', 'added', 'a.txt', undefined]
        ]);
        const head = git(root, 'rev-parse', 'HEAD').trim();
        assert.strictEqual(page.entries[0].commit.oid, head);
        assert.strictEqual(page.entries[0].commit.shortOid, head.substring(0, page.entries[0].commit.shortOid.length));
        assert.strictEqual(page.entries[0].commit.parents.length, 1);
        assert.deepStrictEqual(page.entries[3].commit.parents, []);
        assert.strictEqual(page.entries[0].commit.date, 1_700_000_300_000);

        // Pages of 1 across the rename: the same entries, in order, then no cursor.
        const paged: string[] = [];
        let cursor: string | undefined;
        do {
            const next = await service.getFileHistory({ repo: root, path: 'b.txt', limit: 1, cursor });
            assert.strictEqual(next.entries.length, 1);
            paged.push(`${next.entries[0].commit.subject}:${next.entries[0].path}`);
            cursor = next.nextCursor;
        } while (cursor);
        assert.deepStrictEqual(paged, ['fourth:b.txt', 'rename:b.txt', 'second:a.txt', 'first:a.txt']);

        const two = await service.getFileHistory({ repo: root, path: 'b.txt', limit: 3 });
        assert.strictEqual(two.entries.length, 3);
        assert.ok(two.nextCursor);
    });
});
