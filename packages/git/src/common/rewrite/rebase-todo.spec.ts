import * as assert from 'assert';
import type { GitRebaseAction, GitRebaseEntry } from '../git-advanced-protocol.js';
import { buildRebaseTodo, defaultSquashMessage, shellQuote, squashGroups, validateRebaseEntries } from './rebase-todo.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const D = 'd'.repeat(40);
const PLAN = [A, B, C, D];

function entries(...actions: GitRebaseAction[]): GitRebaseEntry[] {
    return actions.map((action, i) => ({ oid: PLAN[i], action }));
}

const messagePath = (name: string): string => `/repo/.git/forge-rebase/${name}`;

describe('rebase todo', () => {

    describe('validateRebaseEntries', () => {

        it('accepts every action when the order and the commits are right', () => {
            assert.strictEqual(validateRebaseEntries(PLAN, entries('pick', 'squash', 'fixup', 'drop')), undefined);
            assert.strictEqual(validateRebaseEntries(PLAN, entries('reword', 'edit', 'pick', 'pick')), undefined);
            // Reordered: still every commit exactly once.
            assert.strictEqual(validateRebaseEntries(PLAN, [D, C, B, A].map(oid => ({ oid, action: 'pick' as const }))), undefined);
        });

        it('refuses squash / fixup as the first kept commit', () => {
            assert.match(validateRebaseEntries(PLAN, entries('squash', 'pick', 'pick', 'pick')) ?? '', /first commit cannot be squashed/);
            assert.match(validateRebaseEntries(PLAN, entries('fixup', 'pick', 'pick', 'pick')) ?? '', /first commit cannot be fixed up/);
            // Dropped rows before it do not count as a previous commit.
            assert.match(validateRebaseEntries(PLAN, entries('drop', 'squash', 'pick', 'pick')) ?? '', /first commit/);
        });

        it('wants every plan commit exactly once', () => {
            assert.match(validateRebaseEntries(PLAN, entries('pick', 'pick', 'pick')) ?? '', /missing/);
            assert.match(validateRebaseEntries(PLAN, [...entries('pick', 'pick', 'pick'), { oid: A, action: 'pick' }]) ?? '', /twice/);
            assert.match(validateRebaseEntries(PLAN, [...entries('pick', 'pick', 'pick'), { oid: 'e'.repeat(40), action: 'pick' }]) ?? '', /not in the rebased range/);
            assert.match(validateRebaseEntries(PLAN, []) ?? '', /no commits/);
        });

        it('refuses unknown actions, empty messages and dropping everything', () => {
            const unknown = [{ oid: A, action: 'merge' as unknown as GitRebaseAction }, ...entries('pick', 'pick', 'pick', 'pick').slice(1)];
            assert.match(validateRebaseEntries(PLAN, unknown) ?? '', /Unknown rebase action/);
            const emptyReword = entries('reword', 'pick', 'pick', 'pick').map((e, i) => i === 0 ? { ...e, message: '  \n' } : e);
            assert.match(validateRebaseEntries(PLAN, emptyReword) ?? '', /cannot be empty/);
            const emptySquash = entries('pick', 'squash', 'pick', 'pick').map((e, i) => i === 1 ? { ...e, message: '' } : e);
            assert.match(validateRebaseEntries(PLAN, emptySquash) ?? '', /cannot be empty/);
            assert.match(validateRebaseEntries(PLAN, entries('drop', 'drop', 'drop', 'drop')) ?? '', /At least one commit/);
        });
    });

    describe('buildRebaseTodo', () => {

        it('maps pick / edit / squash / fixup / drop one to one, in the given order', () => {
            const script = buildRebaseTodo([
                { oid: C, action: 'pick' }, { oid: A, action: 'edit' }, { oid: B, action: 'fixup' }, { oid: D, action: 'drop' }
            ], messagePath);
            assert.strictEqual(script.todo, `pick ${C}\nedit ${A}\nfixup ${B}\ndrop ${D}\n`);
            assert.deepStrictEqual(script.messages, []);
        });

        it('rewords with pick + exec amend from a message file; without a message it is a pick', () => {
            const script = buildRebaseTodo([
                { oid: A, action: 'reword', message: 'New subject\n\nBody\n\n\n' }, { oid: B, action: 'reword' }
            ], messagePath);
            assert.strictEqual(script.todo, [
                `pick ${A}`,
                `exec git commit --amend --no-verify --allow-empty -F '/repo/.git/forge-rebase/message-1.txt'`,
                `pick ${B}`,
                ''
            ].join('\n'));
            assert.deepStrictEqual(script.messages, [{ name: 'message-1.txt', text: 'New subject\n\nBody\n' }]);
        });

        it('sets the squash group message after the last commit of the group', () => {
            const script = buildRebaseTodo([
                { oid: A, action: 'pick' },
                { oid: B, action: 'squash', message: 'Combined' },
                { oid: C, action: 'drop' },
                { oid: D, action: 'fixup' }
            ], messagePath);
            assert.strictEqual(script.todo, [
                `pick ${A}`, `squash ${B}`, `drop ${C}`, `fixup ${D}`,
                `exec git commit --amend --no-verify --allow-empty -F '/repo/.git/forge-rebase/message-1.txt'`,
                ''
            ].join('\n'));
            assert.deepStrictEqual(script.messages, [{ name: 'message-1.txt', text: 'Combined\n' }]);
        });

        it('keeps git\'s combined message without a group message; separate groups get separate messages', () => {
            const plain = buildRebaseTodo(entries('pick', 'squash', 'pick', 'fixup'), messagePath);
            assert.strictEqual(plain.todo, `pick ${A}\nsquash ${B}\npick ${C}\nfixup ${D}\n`);
            const two = buildRebaseTodo([
                { oid: A, action: 'reword', message: 'A2' },
                { oid: B, action: 'squash', message: 'AB' },
                { oid: C, action: 'pick' },
                { oid: D, action: 'squash', message: 'CD' }
            ], messagePath);
            assert.deepStrictEqual(two.todo.split('\n').filter(Boolean).map(line => line.replace(/'.*'/, '<file>')), [
                `pick ${A}`, 'exec git commit --amend --no-verify --allow-empty -F <file>',
                `squash ${B}`, 'exec git commit --amend --no-verify --allow-empty -F <file>',
                `pick ${C}`,
                `squash ${D}`, 'exec git commit --amend --no-verify --allow-empty -F <file>'
            ]);
            assert.deepStrictEqual(two.messages.map(m => m.text), ['A2\n', 'AB\n', 'CD\n']);
        });

        it('quotes message paths for the shell', () => {
            assert.strictEqual(shellQuote(`/tmp/it's here`), `'/tmp/it'\\''s here'`);
        });
    });

    it('finds squash groups and their default message', () => {
        assert.deepStrictEqual(squashGroups(['pick', 'squash', 'fixup', 'pick', 'pick', 'drop', 'squash']), [[0, 1, 2], [4, 6]]);
        assert.deepStrictEqual(squashGroups(['pick', 'pick', 'drop']), []);
        assert.strictEqual(defaultSquashMessage(['First\n\nbody\n', 'Second\n']), 'First\n\nbody\n\nSecond');
    });
});
