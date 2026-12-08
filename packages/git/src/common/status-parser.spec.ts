import * as assert from 'assert';
import { excludeFolders, isPathInside, parseStatusV2 } from './status-parser.js';
import { expandRenamePaths, mergeStatus, statusKey } from './status-merge.js';

const SAMPLE = [
    '# branch.oid 42dccc3860fcebcf49780d9dc317c64761997a97',
    '# branch.head main',
    '# branch.upstream origin/main',
    '# branch.ab +2 -1',
    '2 R. N... 100644 100644 100644 7898192 7898192 R100 b.txt', 'a.txt',
    '1 .M N... 100644 100644 100644 587be6b 587be6b my file.txt',
    '1 A. N... 000000 100644 100644 0000000 1234567 ünïcode/файл.ts',
    '1 .D N... 100644 100644 000000 1234567 1234567 gone.txt',
    '1 MM N... 100644 100644 100644 1234567 1234567 both.txt',
    '1 .T N... 100644 100644 120000 1234567 1234567 link',
    '1 .M SC.. 160000 160000 160000 1234567 1234567 sub module',
    'u UU N... 100644 100644 100644 100644 1111111 2222222 3333333 conflict file.txt',
    '2 C. N... 100644 100644 100644 7898192 7898192 C75 copy.txt', 'orig.txt',
    '? new file.txt',
    '! node_modules/',
    '! x.log',
    ''
].join('\0');

describe('git status parser (porcelain v2)', () => {

    it('parses branch headers', () => {
        const status = parseStatusV2(SAMPLE);
        assert.deepStrictEqual(status.branch, { head: 'main', oid: '42dccc3860fcebcf49780d9dc317c64761997a97', detached: false, upstream: 'origin/main', ahead: 2, behind: 1 });
    });

    it('parses every record kind, paths with spaces and unicode, sorted by path', () => {
        const status = parseStatusV2(SAMPLE);
        const summary = status.changes.map(c => `${c.kind}:${c.path}${c.origPath ? `<${c.origPath}` : ''}:${c.xy}:${c.staged ? 'S' : ''}${c.unstaged ? 'U' : ''}${c.submodule ? ':sub' : ''}`);
        assert.deepStrictEqual(summary, [
            'renamed:b.txt<a.txt:R.:S',
            'modified:both.txt:MM:SU',
            'conflict:conflict file.txt:UU:SU',
            'copied:copy.txt<orig.txt:C.:S',
            'deleted:gone.txt:.D:U',
            'typechange:link:.T:U',
            'modified:my file.txt:.M:U',
            'untracked:new file.txt:??:U',
            'modified:sub module:.M:U:sub',
            'added:ünïcode/файл.ts:A.:S'
        ]);
        assert.deepStrictEqual(status.ignored, ['node_modules/', 'x.log']);
        assert.strictEqual(status.truncated, false);
    });

    it('handles detached HEAD and an empty repository', () => {
        assert.deepStrictEqual(parseStatusV2('# branch.oid abc\0# branch.head (detached)\0').branch,
            { head: undefined, oid: 'abc', detached: true, ahead: 0, behind: 0 });
        assert.deepStrictEqual(parseStatusV2('# branch.oid (initial)\0# branch.head main\0? a\0').branch,
            { head: 'main', oid: undefined, detached: false, ahead: 0, behind: 0 });
    });

    it('caps the change list', () => {
        const output = Array.from({ length: 10 }, (_, i) => `? f${i}`).join('\0');
        const status = parseStatusV2(output, 4);
        assert.strictEqual(status.changes.length, 4);
        assert.strictEqual(status.truncated, true);
    });

    it('excludes nested repository folders', () => {
        const status = parseStatusV2('? inner/\0? inner2.txt\0? a.txt\0! inner/build/\0');
        const filtered = excludeFolders(status, ['inner']);
        assert.deepStrictEqual(filtered.changes.map(c => c.path), ['a.txt', 'inner2.txt']);
        assert.deepStrictEqual(filtered.ignored, []);
        assert.ok(isPathInside('a/b', 'a') && isPathInside('a', 'a/') && !isPathInside('ab', 'a') && isPathInside('x', ''));
    });
});

describe('git status merge (incremental)', () => {

    const full = parseStatusV2(['# branch.oid 1', '# branch.head main', '1 .M N... 100644 100644 100644 1 1 a.txt',
        '1 .M N... 100644 100644 100644 1 1 dir/b.txt', '? dir/c.txt', '2 R. N... 100644 100644 100644 1 1 R100 new.txt', 'old.txt',
        '! dir/ignored.log', ''].join('\0'));

    it('replaces only the covered paths and takes the fresh branch info', () => {
        const partial = parseStatusV2(['# branch.oid 2', '# branch.head main', '1 .M N... 100644 100644 100644 1 1 dir/d.txt', ''].join('\0'));
        const merged = mergeStatus(full, partial, ['dir']);
        assert.deepStrictEqual(merged.changes.map(c => c.path), ['a.txt', 'dir/d.txt', 'new.txt']);
        assert.deepStrictEqual(merged.ignored, []);
        assert.strictEqual(merged.branch.oid, '2');
    });

    it('a clean file disappears from the list', () => {
        const merged = mergeStatus(full, parseStatusV2('# branch.oid 1\0# branch.head main\0'), ['a.txt']);
        assert.deepStrictEqual(merged.changes.map(c => c.path), ['dir/b.txt', 'dir/c.txt', 'new.txt']);
    });

    it('expands pathspecs to both sides of a rename', () => {
        assert.deepStrictEqual(expandRenamePaths(full, ['old.txt']).sort(), ['new.txt', 'old.txt']);
        assert.deepStrictEqual(expandRenamePaths(full, ['a.txt']), ['a.txt']);
        assert.deepStrictEqual(expandRenamePaths(undefined, ['x']), ['x']);
    });

    it('status key changes with content only', () => {
        assert.strictEqual(statusKey(full, undefined), statusKey(parseStatusV2(['# branch.oid 1', '# branch.head main', '1 .M N... 100644 100644 100644 1 1 a.txt',
            '1 .M N... 100644 100644 100644 1 1 dir/b.txt', '? dir/c.txt', '2 R. N... 100644 100644 100644 1 1 R100 new.txt', 'old.txt',
            '! dir/ignored.log', ''].join('\0')), undefined));
        assert.notStrictEqual(statusKey(full, undefined), statusKey(full, 'merge'));
    });
});
