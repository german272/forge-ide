import * as assert from 'assert';
import { isValidStashRef, parseStashList, parseStashSubject } from './stash-parser.js';

describe('stash parser', () => {

    const oid = (c: string) => c.repeat(40);

    it('parses WIP and custom subjects', () => {
        assert.deepStrictEqual(parseStashSubject('WIP on main: 1a2b3c4 initial'), { branch: 'main', message: 'WIP on main: 1a2b3c4 initial' });
        assert.deepStrictEqual(parseStashSubject('On feature/x: my: message'), { branch: 'feature/x', message: 'my: message' });
        assert.deepStrictEqual(parseStashSubject('WIP on (no branch): abc s'), { branch: undefined, message: 'WIP on (no branch): abc s' });
        assert.deepStrictEqual(parseStashSubject('autostash'), { message: 'autostash' });
    });

    it('parses `git stash list -z` output with indexes and dates', () => {
        const output = [
            `${oid('a')}\x1f1700000000\x1fOn main: second`,
            `\n${oid('b')}\x1f1600000000\x1fWIP on dev: 1234567 first`,
            ''
        ].join('\0');
        const entries = parseStashList(output);
        assert.deepStrictEqual(entries, [
            { ref: 'stash@{0}', index: 0, oid: oid('a'), message: 'second', branch: 'main', date: 1700000000000 },
            { ref: 'stash@{1}', index: 1, oid: oid('b'), message: 'WIP on dev: 1234567 first', branch: 'dev', date: 1600000000000 }
        ]);
        assert.deepStrictEqual(parseStashList(''), []);
        assert.deepStrictEqual(parseStashList('garbage\0'), []);
    });

    it('accepts only stash refs and commit ids', () => {
        assert.ok(isValidStashRef('stash@{0}'));
        assert.ok(isValidStashRef('stash@{12}'));
        assert.ok(isValidStashRef(oid('f')));
        assert.ok(!isValidStashRef('--all'));
        assert.ok(!isValidStashRef('stash@{0}^1'));
        assert.ok(!isValidStashRef('main..dev'));
    });
});
