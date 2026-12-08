import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { formatChord, normalizeChord, toPhysicalKeybinding } from './key-chord.js';
import { renderKeymapTable, TABLE_BEGIN, TABLE_END } from './keymap-docs.js';
import { WEBSTORM_KEYMAP } from './webstorm-keymap.js';

describe('key chords', () => {

    it('normalizes modifier order and aliases', () => {
        assert.strictEqual(normalizeChord('Shift+Ctrl+N', 'default'), 'ctrl+shift+n');
        assert.strictEqual(normalizeChord('command+option+K', 'mac'), 'alt+meta+k');
        assert.strictEqual(normalizeChord('esc', 'default'), 'escape');
        assert.strictEqual(normalizeChord('ctrl+k  ctrl+s', 'default'), 'ctrl+k ctrl+s');
        assert.strictEqual(normalizeChord('shift shift', 'mac'), 'shift shift');
    });

    it('rejects malformed chords', () => {
        assert.throws(() => normalizeChord('ctrl+ctrl+a', 'default'));
        assert.throws(() => normalizeChord('ctrl+a+b', 'default'));
        assert.throws(() => normalizeChord('ctrl+', 'default'));
        assert.throws(() => normalizeChord('ctrl+banana', 'default'));
        assert.throws(() => normalizeChord('meta+a', 'default'));
    });

    it('registers printable keys as physical scan codes', () => {
        assert.strictEqual(toPhysicalKeybinding('cmd+shift+o', 'mac'), 'cmd+shift+[KeyO]');
        assert.strictEqual(toPhysicalKeybinding('ctrl+alt+1', 'default'), 'ctrl+alt+[Digit1]');
        assert.strictEqual(toPhysicalKeybinding('cmd+[', 'mac'), 'cmd+[BracketLeft]');
        assert.strictEqual(toPhysicalKeybinding('cmd+,', 'mac'), 'cmd+[Comma]');
        assert.strictEqual(toPhysicalKeybinding('ctrl+shift+`', 'default'), 'ctrl+shift+[Backquote]');
        assert.strictEqual(toPhysicalKeybinding('ctrl+alt+left', 'default'), 'ctrl+alt+left');
        assert.strictEqual(toPhysicalKeybinding('shift+f6', 'mac'), 'shift+f6');
        assert.strictEqual(toPhysicalKeybinding('ctrl+k ctrl+s', 'default'), 'ctrl+[KeyK] ctrl+[KeyS]');
    });

    it('formats for people', () => {
        assert.strictEqual(formatChord('ctrl+shift+n', 'default'), 'Ctrl+Shift+N');
        assert.strictEqual(formatChord('ctrl+alt+left', 'default'), 'Ctrl+Alt+←');
        assert.strictEqual(formatChord('cmd+shift+o', 'mac'), '⇧⌘O');
        assert.strictEqual(formatChord('cmd+alt+k', 'mac'), '⌥⌘K');
        assert.strictEqual(formatChord('cmd+[', 'mac'), '⌘[');
        assert.strictEqual(formatChord('alt+f12', 'mac'), '⌥F12');
    });
});

describe('README keymap table', () => {
    it('matches the table in code', () => {
        // lib/common/*.spec.js → package root
        const readme = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'README.md');
        const text = fs.readFileSync(readme, 'utf8');
        const begin = text.indexOf(TABLE_BEGIN);
        const end = text.indexOf(TABLE_END);
        assert.ok(begin !== -1 && end > begin, 'README.md has no keymap table markers');
        const actual = text.slice(begin + TABLE_BEGIN.length, end).trim();
        assert.strictEqual(actual, renderKeymapTable(WEBSTORM_KEYMAP),
            'README.md is out of date: paste the output of renderKeymapTable(WEBSTORM_KEYMAP) between the markers');
    });
});
