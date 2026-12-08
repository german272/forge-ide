import * as assert from 'assert';
import { parseRebasePlanLog, planCommitsBlocked } from './rebase-plan.js';

describe('rebase plan parser', () => {

    it('parses `git log -z` records with full messages', () => {
        const record = (fields: string[]): string => fields.join('\x1f');
        const stdout = [
            record(['a'.repeat(40), 'aaaaaaa', 'p'.repeat(40), 'Ann', 'ann@x.io', '1700000000', 'Subject one\n\nBody line\n']),
            '\n' + record(['b'.repeat(40), 'bbbbbbb', `${'a'.repeat(40)} ${'c'.repeat(40)}`, 'Bob', 'bob@x.io', '1700000100', 'Merge it\n'])
        ].join('\0') + '\0';
        const commits = parseRebasePlanLog(stdout);
        assert.strictEqual(commits.length, 2);
        assert.deepStrictEqual(commits[0], {
            oid: 'a'.repeat(40), shortOid: 'aaaaaaa', parents: ['p'.repeat(40)], subject: 'Subject one', author: 'Ann',
            authorEmail: 'ann@x.io', date: 1_700_000_000_000, refs: [], message: 'Subject one\n\nBody line'
        });
        assert.deepStrictEqual(commits[1].parents.length, 2);
        assert.match(planCommitsBlocked(commits) ?? '', /merge commit \(bbbbbbb Merge it\)/);
        assert.strictEqual(planCommitsBlocked(commits.slice(0, 1)), undefined);
    });

    it('parses a root commit (no parents) and ignores empty input', () => {
        const commits = parseRebasePlanLog(['r'.repeat(40), 'rrrrrrr', '', 'R', 'r@x.io', '1', 'init\n'].join('\x1f') + '\0');
        assert.deepStrictEqual(commits[0].parents, []);
        assert.deepStrictEqual(parseRebasePlanLog(''), []);
    });
});
