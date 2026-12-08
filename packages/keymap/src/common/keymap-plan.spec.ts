import * as assert from 'assert';
import { ForgeCommands } from '@forge/core';
import { normalizeChord } from './key-chord.js';
import { KeymapEntry } from './keymap-model.js';
import {
    buildClaims, ChordClaim, PASSTHROUGH_COMMAND, planKeybindings, planSignature, resolveEntryCommand, shouldShadow, swallowedKeybindings
} from './keymap-plan.js';
import { KeymapFutureCommands, TheiaCommandIds, WEBSTORM_KEYMAP } from './webstorm-keymap.js';

const entry = (overrides: Partial<KeymapEntry> & Pick<KeymapEntry, 'id' | 'command'>): KeymapEntry => ({
    action: overrides.id,
    keys: { default: 'ctrl+e', mac: 'cmd+e' },
    stage: 1,
    ...overrides
});

const has = (...ids: string[]) => (id: string) => ids.includes(id);

describe('keymap plan', () => {

    it('prefers the command and falls back while it is missing', () => {
        const e = entry({ id: 'find', command: 'forge.find', fallbackCommand: 'theia.find' });
        assert.strictEqual(resolveEntryCommand(e, has('forge.find', 'theia.find')), 'forge.find');
        assert.strictEqual(resolveEntryCommand(e, has('theia.find')), 'theia.find');
        assert.strictEqual(resolveEntryCommand(e, has()), undefined);
    });

    it('plans only chord entries whose command exists, with the platform keys', () => {
        const entries = [
            entry({ id: 'a', command: 'cmd.a', keys: { default: 'ctrl+e', mac: 'cmd+e' } }),
            entry({ id: 'b', command: 'cmd.missing' }),
            entry({ id: 'c', command: 'cmd.c', trigger: 'double-shift', keys: { default: 'shift shift', mac: 'shift shift' } }),
            entry({ id: 'd', command: 'cmd.d', args: 'x', when: 'terminalFocus', keys: { default: 'alt+1', mac: 'cmd+1' } })
        ];
        const planned = planKeybindings(entries, 'mac', has('cmd.a', 'cmd.c', 'cmd.d'));
        assert.deepStrictEqual(planned.map(p => [p.entry.id, p.command, p.keybinding, p.when, p.args]), [
            ['a', 'cmd.a', 'cmd+[KeyE]', undefined, undefined],
            ['d', 'cmd.d', 'cmd+[Digit1]', 'terminalFocus', 'x']
        ]);
    });

    it('swallows each replaced chord once and never layered ones', () => {
        const planned = planKeybindings([
            entry({ id: 'renameSymbol', command: 'rename.symbol', keys: { default: 'shift+f6', mac: 'shift+f6' }, when: 'editorTextFocus' }),
            entry({ id: 'renameFile', command: 'rename.file', keys: { default: 'shift+f6', mac: 'shift+f6' }, when: 'filesExplorerFocus' }),
            entry({ id: 'back', command: 'back', keys: { default: 'ctrl+alt+left', mac: 'cmd+[' } }),
            entry({ id: 'newTerminal', command: 'terminal.new', keys: { default: 'ctrl+shift+t', mac: 'cmd+t' }, when: 'terminalFocus', conflicts: 'layer' })
        ], 'mac', () => true);
        assert.deepStrictEqual(swallowedKeybindings(planned), ['shift+f6', 'cmd+[BracketLeft]']);
    });

    it('changes the signature when a later command appears', () => {
        const all = (id: string) => id !== KeymapFutureCommands.FIND_IN_FILES;
        const before = planSignature(planKeybindings(WEBSTORM_KEYMAP, 'default', all));
        const after = planSignature(planKeybindings(WEBSTORM_KEYMAP, 'default', () => true));
        assert.notStrictEqual(before, after);
        assert.strictEqual(before, planSignature(planKeybindings(WEBSTORM_KEYMAP, 'default', all)));
    });

    it('binds the stage 1 Theia and Forge commands and leaves later stages out', () => {
        const stage1 = [
            ...Object.values(TheiaCommandIds),
            ForgeCommands.TOGGLE_TOOL_WINDOW, ForgeCommands.HIDE_ALL_TOOL_WINDOWS, ForgeCommands.FOCUS_EDITOR, ForgeCommands.SEARCH_EVERYWHERE
        ];
        const planned = planKeybindings(WEBSTORM_KEYMAP, 'default', id => stage1.includes(id));
        const ids = planned.map(p => p.entry.id);
        for (const id of ['findAction', 'goToFile', 'recentFiles', 'findInFiles', 'navigateBack', 'toolWindow.project', 'toolWindow.terminal', 'hideAllToolWindows', 'settings', 'rename.symbol', 'terminal.new']) {
            assert.ok(ids.includes(id), `${id} is not bound`);
        }
        for (const id of ['git.commit', 'project.next', 'project.switchTo1', 'run.run', 'terminal.next', 'diff.nextChange']) {
            assert.ok(!ids.includes(id), `${id} is bound before its stage`);
        }
        // Special triggers never become Theia keybindings.
        assert.ok(!ids.includes('searchEverywhere') && !ids.includes('focusEditor'));
        // Find in Files runs Theia's search until the Forge popup exists.
        assert.strictEqual(planned.find(p => p.entry.id === 'findInFiles')?.command, TheiaCommandIds.SEARCH_IN_WORKSPACE);
    });
});

describe('conflict shadowing', () => {

    /** Stand-in for Theia's resolution: authored keys resolve, physical `[KeyX]` tokens map to the same chord. */
    const chordOf = (keybinding: string) =>
        normalizeChord(keybinding.replace(/\[Key([A-Z])\]/g, (_, c: string) => c.toLowerCase()).replace(/\[Digit(\d)\]/g, '$1'), 'default');

    const claims = buildClaims(planKeybindings([
        entry({ id: 'recent', command: 'recent', keys: { default: 'ctrl+e', mac: 'cmd+e' } }),
        entry({ id: 'project', command: 'toggle', args: 'project', keys: { default: 'alt+1', mac: 'cmd+1' }, winsInTerminal: true }),
        entry({ id: 'newTerminal', command: 'terminal.new', keys: { default: 'ctrl+shift+t', mac: 'cmd+t' }, when: 'terminalFocus', conflicts: 'layer' })
    ], 'default', () => true), chordOf);

    const existing = (command: string, keybinding: string, when?: string) => ({ command, when, chord: chordOf(keybinding) });

    it('claims the logical chord of the authored keys as well as the physical one', () => {
        const logical = (keybinding: string) => keybinding.includes('[') ? `physical:${keybinding}` : normalizeChord(keybinding, 'mac');
        const both = buildClaims(planKeybindings([entry({ id: 'goToFile', command: 'open', keys: { default: 'ctrl+shift+n', mac: 'cmd+shift+o' } })], 'mac', () => true), logical);
        assert.deepStrictEqual([...both.keys()], ['physical:cmd+shift+[KeyO]', 'shift+meta+o']);
    });

    it('groups claims by resolved chord', () => {
        const recent: ChordClaim[] | undefined = claims.get('ctrl+e');
        assert.deepStrictEqual(recent, [{ command: 'recent', conflicts: 'replace', winsInTerminal: false }]);
        assert.strictEqual(claims.size, 3);
    });

    it('shadows other commands on a replaced chord, whatever their when', () => {
        assert.strictEqual(shouldShadow(existing('workbench.action.quickOpen', 'ctrl+e'), claims), true);
        assert.strictEqual(shouldShadow(existing('editor.something', 'ctrl+e', 'editorTextFocus'), claims), true);
    });

    it('keeps bindings of the same command and of other chords', () => {
        assert.strictEqual(shouldShadow(existing('recent', 'ctrl+e'), claims), false);
        assert.strictEqual(shouldShadow(existing('other', 'ctrl+shift+e'), claims), false);
        assert.strictEqual(shouldShadow({ command: 'other', chord: undefined }, claims), false);
    });

    it('never touches removal entries', () => {
        assert.strictEqual(shouldShadow(existing('-workbench.action.quickOpen', 'ctrl+e'), claims), false);
    });

    it('keeps defaults under layered entries', () => {
        assert.strictEqual(shouldShadow(existing('workbench.action.reopenClosedEditor', 'ctrl+shift+t'), claims), false);
    });

    it('keeps terminal passthroughs unless the entry must win in the terminal', () => {
        assert.strictEqual(shouldShadow(existing(PASSTHROUGH_COMMAND, 'ctrl+e', 'terminalFocus'), claims), false);
        assert.strictEqual(shouldShadow(existing(PASSTHROUGH_COMMAND, 'alt+1', 'terminalFocus'), claims), true);
    });
});
