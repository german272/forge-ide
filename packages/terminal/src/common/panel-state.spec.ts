import * as assert from 'assert';
import {
    hasVisibleText, INITIAL_PANEL_STATE, measureStart, PanelEvent, PanelOptions, PanelState, reducePanel,
    sortScripts, TOGGLE_MARK_MAX_AGE_MS, togglePin
} from './panel-state.js';

const manual: PanelOptions = { autoHide: false };
const autoHide: PanelOptions = { autoHide: true };

function run(events: PanelEvent[], options = manual, from: PanelState = INITIAL_PANEL_STATE): { state: PanelState; effects: string[] } {
    let state = from;
    const effects: string[] = [];
    for (const event of events) {
        const transition = reducePanel(state, event, options);
        state = transition.state;
        effects.push(...transition.effects);
    }
    return { state, effects };
}

describe('terminal panel state', () => {

    it('Esc in the terminal focuses the editor and arms the second Esc', () => {
        const { state, effects } = run([{ type: 'shown' }, { type: 'escapeInTerminal', altScreen: false }, { type: 'editorFocused', byEscape: true }]);
        assert.deepStrictEqual(effects, ['focusEditor']);
        assert.strictEqual(state.visible, true);
        assert.strictEqual(state.escArmed, true);
        const second = reducePanel(state, { type: 'escapeInEditor' }, manual);
        assert.deepStrictEqual(second.effects, ['hidePanel']);
        assert.strictEqual(second.state.escArmed, false);
    });

    it('Esc goes to a full-screen app', () => {
        const { state, effects } = run([{ type: 'shown' }, { type: 'escapeInTerminal', altScreen: true }]);
        assert.deepStrictEqual(effects, ['passToTerminal']);
        assert.strictEqual(state.escArmed, false);
    });

    it('other keys, focus changes and the timeout disarm', () => {
        const armed = run([{ type: 'shown' }, { type: 'escapeInTerminal', altScreen: false }, { type: 'editorFocused', byEscape: true }]).state;
        const { state, effects } = run([{ type: 'disarm' }, { type: 'escapeInEditor' }], manual, armed);
        assert.deepStrictEqual(effects, []);
        assert.strictEqual(state.visible, true);
    });

    it('focusing the editor by other means does not arm', () => {
        const { state } = run([{ type: 'shown' }, { type: 'editorFocused', byEscape: false }, { type: 'escapeInEditor' }]);
        assert.strictEqual(state.escArmed, false);
        assert.strictEqual(state.visible, true);
    });

    it('auto-hide hides the panel when the editor gets focus', () => {
        assert.deepStrictEqual(run([{ type: 'shown' }, { type: 'editorFocused', byEscape: false }], autoHide).effects, ['hidePanel']);
        assert.deepStrictEqual(run([{ type: 'shown' }, { type: 'escapeInTerminal', altScreen: false }, { type: 'editorFocused', byEscape: true }], autoHide).effects,
            ['focusEditor', 'hidePanel']);
        assert.deepStrictEqual(run([{ type: 'editorFocused', byEscape: false }], autoHide).effects, []);
    });

    it('hiding disarms and a hidden panel ignores the second Esc', () => {
        const armed = run([{ type: 'shown' }, { type: 'escapeInTerminal', altScreen: false }, { type: 'editorFocused', byEscape: true }]).state;
        const { state, effects } = run([{ type: 'hidden' }, { type: 'escapeInEditor' }], manual, armed);
        assert.deepStrictEqual(effects, []);
        assert.strictEqual(state.escArmed, false);
        assert.strictEqual(state.visible, false);
    });

    it('unmaximizes on hide and maximizes again on the next show', () => {
        const { state, effects } = run([{ type: 'shown' }, { type: 'maximizeChanged', maximized: true }, { type: 'hidden' }, { type: 'maximizeChanged', maximized: false }]);
        assert.deepStrictEqual(effects, ['unmaximize']);
        assert.strictEqual(state.restoreMaximized, true);
        const shown = reducePanel(state, { type: 'shown' }, manual);
        assert.deepStrictEqual(shown.effects, ['maximize']);
        assert.strictEqual(shown.state.restoreMaximized, false);
    });

    it('keeps the same state object when nothing changes', () => {
        const state = run([{ type: 'shown' }]).state;
        assert.strictEqual(reducePanel(state, { type: 'disarm' }, manual).state, state);
    });

    it('chooses the start of a measure', () => {
        const mark = { startTime: 1000, toolWindowId: 'terminal' };
        assert.strictEqual(measureStart(5, mark, 1010, 0, 'terminal'), 5);
        assert.strictEqual(measureStart(undefined, mark, 1010, 0, 'terminal'), 1000);
        assert.strictEqual(measureStart(undefined, mark, 1010, 1000, 'terminal'), undefined, 'already consumed');
        assert.strictEqual(measureStart(undefined, { ...mark, toolWindowId: 'project' }, 1010, 0, 'terminal'), undefined);
        assert.strictEqual(measureStart(undefined, mark, 1000 + TOGGLE_MARK_MAX_AGE_MS + 1, 0, 'terminal'), undefined, 'too old');
        assert.strictEqual(measureStart(undefined, undefined, 1010, 0, 'terminal'), undefined);
    });

    it('detects a printed prompt', () => {
        assert.strictEqual(hasVisibleText(['', '   ']), false);
        assert.strictEqual(hasVisibleText(['', 'user@host ~ % ']), true);
        assert.strictEqual(hasVisibleText([]), false);
    });
});

describe('project script order', () => {

    const ids = ['dev', 'build', 'test', 'lint'];

    it('sorts pinned scripts first', () => {
        assert.deepStrictEqual(sortScripts(ids, ['test']), ['test', 'dev', 'build', 'lint']);
        assert.deepStrictEqual(sortScripts(ids, []), ids);
    });

    it('pins and unpins', () => {
        assert.deepStrictEqual(togglePin(ids, [], 'lint'), { order: ['lint', 'dev', 'build', 'test'], pinned: ['lint'] });
        assert.deepStrictEqual(togglePin(ids, ['lint'], 'lint'), { order: ids, pinned: [] });
    });
});
