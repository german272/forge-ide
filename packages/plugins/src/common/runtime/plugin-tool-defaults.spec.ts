import * as assert from 'assert';
import { firstExisting, pendingToolDefaults } from './plugin-tool-defaults.js';

describe('plugin tool defaults', () => {
    const RG = '/app/lib/backend/native/rg';
    const KEY = 'todo-tree.ripgrep.ripgrep';

    it('registers the ripgrep path once Todo Tree declares its setting', () => {
        assert.deepStrictEqual(pendingToolDefaults({ ripgrep: RG }, key => key === KEY, new Set()), [[KEY, RG]]);
    });

    it('waits until the setting is declared by a plugin', () => {
        assert.deepStrictEqual(pendingToolDefaults({ ripgrep: RG }, () => false, new Set()), []);
    });

    it('does not register a default twice', () => {
        assert.deepStrictEqual(pendingToolDefaults({ ripgrep: RG }, () => true, new Set([KEY])), []);
    });

    it('registers nothing when the backend did not find the tool', () => {
        assert.deepStrictEqual(pendingToolDefaults({}, () => true, new Set()), []);
        assert.deepStrictEqual(pendingToolDefaults({ ripgrep: '' }, () => true, new Set()), []);
    });

    it('firstExisting keeps the order of candidates and skips missing ones', () => {
        const existing = new Set(['/b', '/c']);
        assert.strictEqual(firstExisting(['/a', undefined, '/b', '/c'], file => existing.has(file)), '/b');
        assert.strictEqual(firstExisting(['/a', undefined], file => existing.has(file)), undefined);
    });
});
