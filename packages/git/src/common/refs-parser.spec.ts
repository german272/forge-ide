import * as assert from 'assert';
import { parseForEachRef, parseLogSummaries, parseNameStatus, parseRecentBranches, parseRemotes, parseTrack } from './refs-parser.js';

describe('git refs parsers', () => {

    it('parses for-each-ref with upstream, track and HEAD', () => {
        const output = [
            ['refs/heads/main', 'aaa', 'origin/main', 'ahead 1, behind 2', '*', '1700000000', ''].join('\0'),
            ['refs/heads/old', 'bbb', 'origin/old', 'gone', ' ', '1600000000', ''].join('\0'),
            ['refs/heads/feature/x', 'ccc', '', '', ' ', '1650000000', ''].join('\0'),
            ['refs/remotes/origin/HEAD', 'aaa', '', '', ' ', '1700000000', 'refs/remotes/origin/main'].join('\0'),
            ['refs/remotes/origin/main', 'aaa', '', '', ' ', '1700000000', ''].join('\0'),
            ['refs/tags/v1', 'ddd', '', '', ' ', '', ''].join('\0'),
            ''
        ].join('\n');
        const refs = parseForEachRef(output);
        assert.deepStrictEqual(refs.map(r => `${r.type}:${r.name}`), ['local:main', 'local:old', 'local:feature/x', 'remote:origin/main', 'tag:v1']);
        assert.deepStrictEqual(refs[0], {
            name: 'main', fullName: 'refs/heads/main', type: 'local', oid: 'aaa', committedAt: 1_700_000_000_000,
            current: true, upstream: 'origin/main', ahead: 1, behind: 2
        });
        assert.strictEqual(refs[1].upstreamGone, true);
        assert.strictEqual(refs[2].upstream, undefined);
        assert.strictEqual(refs[2].current, false);
        assert.strictEqual(refs[4].committedAt, undefined);
        assert.deepStrictEqual(parseTrack(''), { ahead: 0, behind: 0, gone: false });
    });

    it('extracts recent branches from the HEAD reflog', () => {
        const reflog = [
            'checkout: moving from feature to main',
            'commit: something',
            'checkout: moving from main to feature',
            'checkout: moving from bugfix to main',
            'reset: moving to HEAD~1'
        ].join('\n');
        assert.deepStrictEqual(parseRecentBranches(reflog), ['main', 'feature', 'bugfix']);
    });

    it('parses remotes', () => {
        const remotes = parseRemotes('origin\thttps://h/a.git (fetch)\norigin\tgit@h:a.git (push)\nup\t/tmp/x (fetch)\nup\t/tmp/x (push)\n');
        assert.deepStrictEqual(remotes, [
            { name: 'origin', fetchUrl: 'https://h/a.git', pushUrl: 'git@h:a.git' },
            { name: 'up', fetchUrl: '/tmp/x', pushUrl: '/tmp/x' }
        ]);
    });

    it('parses log summaries and name-status', () => {
        const log = ['a1\x1fa\x1fsubject one\x1fAnn\x1f1700000000', '\nb2\x1fb\x1fsubject two\x1fBob\x1f1700000001', ''].join('\0');
        assert.deepStrictEqual(parseLogSummaries(log).map(c => [c.oid, c.subject, c.author, c.date]),
            [['a1', 'subject one', 'Ann', 1_700_000_000_000], ['b2', 'subject two', 'Bob', 1_700_000_001_000]]);
        const changes = parseNameStatus(['M', 'a b.txt', 'R100', 'old', 'new', 'D', 'gone', 'A', 'ünï', ''].join('\0'));
        assert.deepStrictEqual(changes.map(c => `${c.kind}:${c.path}${c.origPath ? `<${c.origPath}` : ''}`), ['modified:a b.txt', 'renamed:new<old', 'deleted:gone', 'added:ünï']);
    });
});
