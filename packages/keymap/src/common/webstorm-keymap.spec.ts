import * as assert from 'assert';
import { ForgeCommands } from '@forge/core';
import { normalizeChord, parseChord } from './key-chord.js';
import { conflictPolicyOf, KeymapEntry, KeymapPlatform, triggerOf } from './keymap-model.js';
import { WEBSTORM_KEYMAP } from './webstorm-keymap.js';

const PLATFORMS: readonly KeymapPlatform[] = ['default', 'mac'];

function byId(id: string): KeymapEntry {
    const entry = WEBSTORM_KEYMAP.find(e => e.id === id);
    assert.ok(entry, `no entry ${id}`);
    return entry;
}

/** Windows/Linux shortcuts of every row of «Горячие клавиши» in docs/spec.md. */
const SPEC_DEFAULT_KEYS = [
    'shift shift', 'ctrl+shift+a', 'ctrl+shift+n', 'ctrl+e', 'ctrl+shift+f', 'ctrl+shift+r', 'alt+3',
    'ctrl+alt+left', 'ctrl+alt+right', 'ctrl+tab', 'ctrl+shift+tab',
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `ctrl+alt+${n}`),
    'alt+1', 'alt+0', 'alt+9', 'alt+7', 'alt+6', 'alt+f12', 'ctrl+`', 'alt+right', 'alt+left', 'ctrl+shift+t',
    'ctrl+shift+f12', 'escape', 'ctrl+k', 'ctrl+alt+k', 'ctrl+shift+k', 'ctrl+t', 'ctrl+shift+`', 'ctrl+alt+z',
    'f7', 'shift+f7', 'shift+f10', 'shift+f9', 'ctrl+f2', 'shift+f6', 'ctrl+alt+s'
];

describe('WebStorm keymap table', () => {

    it('has unique ids', () => {
        const ids = WEBSTORM_KEYMAP.map(e => e.id);
        assert.deepStrictEqual(ids.filter((id, i) => ids.indexOf(id) !== i), []);
    });

    it('defines valid keys for both platforms in every row', () => {
        for (const entry of WEBSTORM_KEYMAP) {
            for (const platform of PLATFORMS) {
                const keys = entry.keys[platform];
                assert.ok(keys && keys.trim(), `${entry.id}: no ${platform} keys`);
                assert.doesNotThrow(() => parseChord(keys, platform), `${entry.id}: bad ${platform} keys "${keys}"`);
            }
        }
    });

    it('never uses cmd outside macOS', () => {
        assert.throws(() => parseChord('cmd+a', 'default'));
        for (const entry of WEBSTORM_KEYMAP) {
            assert.ok(!/\b(cmd|meta|command)\b/.test(entry.keys.default), entry.id);
        }
    });

    it('has no duplicate key chord within the same context', () => {
        for (const platform of PLATFORMS) {
            const seen = new Map<string, string>();
            for (const entry of WEBSTORM_KEYMAP) {
                const key = `${normalizeChord(entry.keys[platform], platform)} | ${entry.when ?? ''}`;
                assert.ok(!seen.has(key), `${platform}: ${entry.id} and ${seen.get(key)} share "${key}"`);
                seen.set(key, entry.id);
            }
        }
    });

    it('covers every row of the spec table', () => {
        const defined = new Set(WEBSTORM_KEYMAP.map(e => normalizeChord(e.keys.default, 'default')));
        for (const keys of SPEC_DEFAULT_KEYS) {
            assert.ok(defined.has(normalizeChord(keys, 'default')), `spec shortcut ${keys} is missing`);
        }
    });

    it('scopes every layered entry with a when clause', () => {
        for (const entry of WEBSTORM_KEYMAP.filter(e => conflictPolicyOf(e) === 'layer')) {
            assert.ok(entry.when, `${entry.id} layers over defaults but applies everywhere`);
        }
    });

    it('lets tool-window shortcuts win in the terminal', () => {
        const toolWindowEntries = WEBSTORM_KEYMAP.filter(e => e.command === ForgeCommands.TOGGLE_TOOL_WINDOW || e.command === ForgeCommands.HIDE_ALL_TOOL_WINDOWS);
        assert.ok(toolWindowEntries.length >= 8);
        for (const entry of toolWindowEntries) {
            assert.strictEqual(entry.winsInTerminal, true, entry.id);
            assert.ok(entry.args !== undefined || entry.command === ForgeCommands.HIDE_ALL_TOOL_WINDOWS, `${entry.id}: no tool window id`);
        }
    });

    it('uses double Shift and unhandled Escape exactly once each', () => {
        assert.strictEqual(WEBSTORM_KEYMAP.filter(e => triggerOf(e) === 'double-shift').length, 1);
        assert.strictEqual(byId('searchEverywhere').command, ForgeCommands.SEARCH_EVERYWHERE);
        assert.strictEqual(WEBSTORM_KEYMAP.filter(e => triggerOf(e) === 'unhandled-escape').length, 1);
        assert.strictEqual(byId('focusEditor').command, ForgeCommands.FOCUS_EDITOR);
    });

    it('assigns a spec stage to every entry', () => {
        for (const entry of WEBSTORM_KEYMAP) {
            assert.ok(Number.isInteger(entry.stage) && entry.stage >= 1 && entry.stage <= 7, entry.id);
        }
    });
});

describe('WebStorm keymap on macOS', () => {

    /** The JetBrains "macOS" keymap, not a blind Ctrl→Cmd swap. */
    const EXPECTED_MAC: Readonly<Record<string, string>> = {
        findAction: 'cmd+shift+a',
        goToFile: 'cmd+shift+o',
        recentFiles: 'cmd+e',
        findInFiles: 'cmd+shift+f',
        replaceInFiles: 'cmd+shift+r',
        'toolWindow.find': 'cmd+3',
        navigateBack: 'cmd+[',
        navigateForward: 'cmd+]',
        'toolWindow.project': 'cmd+1',
        'toolWindow.commit': 'cmd+0',
        'toolWindow.gitLog': 'cmd+9',
        'toolWindow.structure': 'cmd+7',
        'toolWindow.problems': 'cmd+6',
        'toolWindow.terminal': 'alt+f12',
        'terminal.new': 'cmd+t',
        'terminal.next': 'cmd+shift+]',
        'terminal.previous': 'cmd+shift+[',
        hideAllToolWindows: 'cmd+shift+f12',
        'git.commit': 'cmd+k',
        'git.commitAndPush': 'cmd+alt+k',
        'git.push': 'cmd+shift+k',
        'git.updateProject': 'cmd+t',
        'git.rollbackFile': 'cmd+alt+z',
        'run.run': 'ctrl+r',
        'run.debug': 'ctrl+d',
        'run.stop': 'cmd+f2',
        'rename.symbol': 'shift+f6',
        'editor.duplicate': 'cmd+d',
        'commit.showDiff': 'cmd+d',
        'editor.addNextOccurrence': 'ctrl+g',
        'editor.goToLine': 'cmd+l',
        settings: 'cmd+,'
    };

    for (const [id, keys] of Object.entries(EXPECTED_MAC)) {
        it(`${id} → ${keys}`, () => {
            assert.strictEqual(normalizeChord(byId(id).keys.mac, 'mac'), normalizeChord(keys, 'mac'));
        });
    }

    it('keeps Control only where JetBrains or macOS itself requires it', () => {
        // ⌃Tab (Switcher), ⌃` / ⌃⇧` (⌘` cycles windows), ⌃R / ⌃D (Run / Debug), ⌃G (next occurrence).
        const allowed = new Set(['project.next', 'project.previous', 'toolWindow.terminal.backquote', 'git.branches', 'run.run', 'run.debug',
            'editor.addNextOccurrence']);
        for (const entry of WEBSTORM_KEYMAP) {
            const usesControl = parseChord(entry.keys.mac, 'mac').some(stroke => stroke.modifiers.includes('ctrl'));
            assert.strictEqual(usesControl, allowed.has(entry.id), `${entry.id}: ${entry.keys.mac}`);
        }
    });

    it('maps project numbers to ⌘⌥1…9', () => {
        for (let n = 1; n <= 9; n++) {
            const entry = byId(`project.switchTo${n}`);
            assert.strictEqual(entry.args, n);
            assert.strictEqual(normalizeChord(entry.keys.mac, 'mac'), `alt+meta+${n}`);
        }
    });
});
