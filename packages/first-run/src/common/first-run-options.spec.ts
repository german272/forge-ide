import * as assert from 'node:assert/strict';
import { initialSelection, KEYMAP_OPTIONS, normalizeFirstRunChoice, parseFirstRunChoice, THEME_OPTIONS } from './first-run-options.js';

describe('first-run options', () => {

    it('offers WebStorm first and Forge Dark first, three example shortcuts per keymap', () => {
        assert.deepEqual(KEYMAP_OPTIONS.map(option => option.id), ['webstorm', 'vscode']);
        assert.deepEqual(THEME_OPTIONS.map(option => option.id), ['forge-dark', 'forge-light']);
        for (const option of KEYMAP_OPTIONS) {
            assert.equal(option.examples.length, 3, option.id);
            assert.ok(option.description.length > 0 && !option.description.includes('\n'), option.id);
        }
    });

    it('parses a valid marker', () => {
        assert.deepEqual(parseFirstRunChoice('{"keymap":"vscode","theme":"forge-light","completedAt":42}'),
            { keymap: 'vscode', theme: 'forge-light', completedAt: 42 });
    });

    it('treats a missing completedAt as 0 (the launcher writes 0)', () => {
        assert.deepEqual(parseFirstRunChoice('{"keymap":"webstorm","theme":"forge-dark"}'),
            { keymap: 'webstorm', theme: 'forge-dark', completedAt: 0 });
    });

    it('rejects broken markers', () => {
        assert.equal(parseFirstRunChoice(''), undefined);
        assert.equal(parseFirstRunChoice('null'), undefined);
        assert.equal(parseFirstRunChoice('[]'), undefined);
        assert.equal(parseFirstRunChoice('{"keymap":"emacs","theme":"forge-dark"}'), undefined);
        assert.equal(parseFirstRunChoice('{"keymap":"vscode","theme":"monokai"}'), undefined);
    });

    it('normalizes a choice from RPC: unknown values become defaults, missing time becomes now', () => {
        assert.deepEqual(normalizeFirstRunChoice(undefined, 7), { keymap: 'webstorm', theme: 'forge-dark', completedAt: 7 });
        assert.deepEqual(normalizeFirstRunChoice({ keymap: 'vscode', theme: 'forge-light', completedAt: 5 }, 7),
            { keymap: 'vscode', theme: 'forge-light', completedAt: 5 });
        const bogus = JSON.parse('{"keymap":"vim","theme":1,"completedAt":-1}') as Parameters<typeof normalizeFirstRunChoice>[0];
        assert.deepEqual(normalizeFirstRunChoice(bogus, 7), { keymap: 'webstorm', theme: 'forge-dark', completedAt: 7 });
    });

    it('starts the dialog from the current keymap and a Forge theme, defaults otherwise', () => {
        assert.deepEqual(initialSelection(undefined, undefined), { keymap: 'webstorm', theme: 'forge-dark' });
        assert.deepEqual(initialSelection('vscode', 'forge-light'), { keymap: 'vscode', theme: 'forge-light' });
        assert.deepEqual(initialSelection('vscode', 'dark-plus'), { keymap: 'vscode', theme: 'forge-dark' });
    });
});
