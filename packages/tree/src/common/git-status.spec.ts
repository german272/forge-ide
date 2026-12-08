import * as assert from 'assert';
import { GitStatusIndex, gitStatusColor, parsePorcelainV2 } from './git-status.js';

const HASH = '0123456789abcdef0123456789abcdef01234567';

function record1(xy: string, path: string): string {
    return `1 ${xy} N... 100644 100644 100644 ${HASH} ${HASH} ${path}`;
}

describe('git status porcelain v2 parsing', () => {

    it('parses ordinary, renamed, unmerged, untracked and ignored entries', () => {
        const output = [
            '# branch.oid ' + HASH,
            record1('.M', 'src/index.ts'),
            record1('A.', 'src/new file.ts'),
            record1('D.', 'old.ts'),
            `2 R. N... 100644 100644 100644 ${HASH} ${HASH} R100 src/renamed.ts`, 'src/original.ts',
            `u UU N... 100644 100644 100644 100644 ${HASH} ${HASH} ${HASH} conflict.ts`,
            '? notes.txt',
            '? scratch/',
            '! node_modules/',
            '! .env',
            ''
        ].join('\0');
        assert.deepStrictEqual(parsePorcelainV2(output), [
            { path: 'src/index.ts', status: 'modified' },
            { path: 'src/new file.ts', status: 'added' },
            { path: 'old.ts', status: 'deleted' },
            { path: 'src/renamed.ts', status: 'renamed' },
            { path: 'conflict.ts', status: 'conflict' },
            { path: 'notes.txt', status: 'untracked' },
            { path: 'scratch', status: 'untracked', isDir: true },
            { path: 'node_modules', status: 'ignored', isDir: true },
            { path: '.env', status: 'ignored' }
        ]);
    });

    it('keeps only entries inside the project when it is a subfolder of the repository', () => {
        const output = [record1('.M', 'packages/app/src/a.ts'), record1('.M', 'packages/other/b.ts'), '! packages/app/dist/', ''].join('\0');
        assert.deepStrictEqual(parsePorcelainV2(output, 'packages/app/'), [
            { path: 'src/a.ts', status: 'modified' },
            { path: 'dist', status: 'ignored', isDir: true }
        ]);
    });

    it('maps a folder entry containing the whole project to the root', () => {
        assert.deepStrictEqual(parsePorcelainV2('! build/\0', 'build/app'), [{ path: '', status: 'ignored', isDir: true }]);
    });

    it('returns nothing for empty output', () => {
        assert.deepStrictEqual(parsePorcelainV2(''), []);
    });
});

describe('git status index', () => {

    const index = new GitStatusIndex(parsePorcelainV2([
        record1('.M', 'src/index.ts'),
        '? scratch/',
        '! node_modules/',
        ''
    ].join('\0')));

    it('looks up files and inherits untracked/ignored folder status', () => {
        assert.strictEqual(index.get('src/index.ts'), 'modified');
        assert.strictEqual(index.get('src/other.ts'), undefined);
        assert.strictEqual(index.get('scratch'), 'untracked');
        assert.strictEqual(index.get('scratch/a/b.ts'), 'untracked');
        assert.strictEqual(index.get('node_modules/react/index.js'), 'ignored');
        assert.strictEqual(index.get('node_modules_x'), undefined);
        assert.ok(!index.isEmpty);
        assert.ok(GitStatusIndex.EMPTY.isEmpty);
    });

    it('groups statuses into JetBrains colours', () => {
        assert.strictEqual(gitStatusColor('modified'), 'modified');
        assert.strictEqual(gitStatusColor('renamed'), 'modified');
        assert.strictEqual(gitStatusColor('added'), 'added');
        assert.strictEqual(gitStatusColor('untracked'), 'added');
        assert.strictEqual(gitStatusColor('ignored'), 'ignored');
        assert.strictEqual(gitStatusColor('conflict'), 'conflict');
        assert.strictEqual(gitStatusColor('deleted'), undefined);
        assert.strictEqual(gitStatusColor(undefined), undefined);
    });
});
