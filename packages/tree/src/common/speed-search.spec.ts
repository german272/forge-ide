import * as assert from 'assert';
import { findMatchingRow, matchSpeedSearch } from './speed-search.js';

describe('tree speed search', () => {

    it('matches substrings case-insensitively', () => {
        assert.deepStrictEqual(matchSpeedSearch('serv', 'UserService.ts'), [{ start: 4, end: 8 }]);
        assert.deepStrictEqual(matchSpeedSearch('JSON', 'package.json'), [{ start: 8, end: 12 }]);
        assert.deepStrictEqual(matchSpeedSearch('', 'anything'), []);
    });

    it('matches word starts and camel humps', () => {
        assert.deepStrictEqual(matchSpeedSearch('us', 'user-service.ts'), [{ start: 0, end: 2 }]);
        assert.deepStrictEqual(matchSpeedSearch('sts', 'UserService.ts'), [{ start: 4, end: 5 }, { start: 12, end: 14 }]);
        assert.deepStrictEqual(matchSpeedSearch('userts', 'UserService.ts'), [{ start: 0, end: 4 }, { start: 12, end: 14 }]);
        assert.deepStrictEqual(matchSpeedSearch('uct', 'user.controller.ts'), [{ start: 0, end: 1 }, { start: 5, end: 6 }, { start: 16, end: 17 }]);
    });

    it('rejects names that do not match', () => {
        assert.strictEqual(matchSpeedSearch('xyz', 'UserService.ts'), undefined);
        assert.strictEqual(matchSpeedSearch('sr', 'UserService.ts'), undefined);
    });

    it('finds the next matching row with wrap-around', () => {
        const labels = ['src', 'test', 'index.ts', 'README.md', 'tsconfig.json'];
        const at = (index: number) => labels[index];
        assert.strictEqual(findMatchingRow(labels.length, at, 'ts', 0, 1, true), 2);
        assert.strictEqual(findMatchingRow(labels.length, at, 'ts', 2, 1, false), 4);
        assert.strictEqual(findMatchingRow(labels.length, at, 'ts', 4, 1, false), 2);
        assert.strictEqual(findMatchingRow(labels.length, at, 'ts', 2, -1, false), 4);
        assert.strictEqual(findMatchingRow(labels.length, at, 'te', 1, 1, true), 1);
        assert.strictEqual(findMatchingRow(labels.length, at, 'nope', 0, 1, true), -1);
        assert.strictEqual(findMatchingRow(0, at, 'ts', 0, 1, true), -1);
    });
});
