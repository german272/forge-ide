import * as assert from 'assert';
import {
    arrangeStripes, createEmptyLayoutState, defaultZoneForArea, moveToolWindow, parseLayoutState, resolveZone,
    storedZoneOf, ToolWindowLayoutState, ToolWindowPlacement, zoneToArea
} from './tool-window-model.js';

const BUILTIN: ToolWindowPlacement[] = [
    { id: 'project', defaultZone: 'leftTop', order: 10 },
    { id: 'commit', defaultZone: 'leftTop', order: 20 },
    { id: 'structure', defaultZone: 'leftTop', order: 30 },
    { id: 'terminal', defaultZone: 'leftBottom', order: 10 },
    { id: 'problems', defaultZone: 'leftBottom', order: 30 }
];

function withState(zones: Partial<Record<'leftTop' | 'leftBottom' | 'rightTop' | 'rightBottom', string[]>>): ToolWindowLayoutState {
    return { version: 1, zones: { leftTop: [], leftBottom: [], rightTop: [], rightBottom: [], ...zones } };
}

describe('tool-window-model', () => {

    it('maps zones to shell areas', () => {
        assert.strictEqual(zoneToArea('leftTop'), 'left');
        assert.strictEqual(zoneToArea('rightTop'), 'right');
        assert.strictEqual(zoneToArea('leftBottom'), 'bottom');
        assert.strictEqual(zoneToArea('rightBottom'), 'bottom');
    });

    it('puts undeclared side views on the right and bottom views at the bottom', () => {
        assert.strictEqual(defaultZoneForArea('left'), 'rightTop');
        assert.strictEqual(defaultZoneForArea('right'), 'rightTop');
        assert.strictEqual(defaultZoneForArea('bottom'), 'leftBottom');
        assert.strictEqual(defaultZoneForArea('main'), undefined);
    });

    it('arranges defaults by order, keeping input order on ties', () => {
        const zones = arrangeStripes(createEmptyLayoutState(), [
            ...BUILTIN,
            { id: 'plugin-a', defaultZone: 'rightTop', order: 1000 },
            { id: 'plugin-b', defaultZone: 'rightTop', order: 1000 }
        ]);
        assert.deepStrictEqual(zones.leftTop, ['project', 'commit', 'structure']);
        assert.deepStrictEqual(zones.leftBottom, ['terminal', 'problems']);
        assert.deepStrictEqual(zones.rightTop, ['plugin-a', 'plugin-b']);
        assert.deepStrictEqual(zones.rightBottom, []);
    });

    it('stored placement wins over defaults and skips absent windows', () => {
        const state = withState({ rightTop: ['structure', 'gone'], leftTop: ['commit', 'project'] });
        const zones = arrangeStripes(state, BUILTIN);
        assert.deepStrictEqual(zones.leftTop, ['commit', 'project']);
        assert.deepStrictEqual(zones.rightTop, ['structure']);
    });

    it('moves a window to another zone at the drop index', () => {
        const state = createEmptyLayoutState();
        const shown = arrangeStripes(state, BUILTIN);
        const moved = moveToolWindow(state, shown, 'terminal', 'rightBottom', 0);
        const zones = arrangeStripes(moved, BUILTIN);
        assert.deepStrictEqual(zones.leftBottom, ['problems']);
        assert.deepStrictEqual(zones.rightBottom, ['terminal']);
        assert.strictEqual(storedZoneOf(moved, 'terminal'), 'rightBottom');
    });

    it('reorders inside a zone; the index ignores the dragged button', () => {
        const state = createEmptyLayoutState();
        const shown = arrangeStripes(state, BUILTIN);
        const moved = moveToolWindow(state, shown, 'project', 'leftTop', 2);
        assert.deepStrictEqual(arrangeStripes(moved, BUILTIN).leftTop, ['commit', 'structure', 'project']);
        const first = moveToolWindow(state, shown, 'structure', 'leftTop', 0);
        assert.deepStrictEqual(arrangeStripes(first, BUILTIN).leftTop, ['structure', 'project', 'commit']);
    });

    it('clamps out-of-range indexes', () => {
        const state = createEmptyLayoutState();
        const shown = arrangeStripes(state, BUILTIN);
        assert.deepStrictEqual(arrangeStripes(moveToolWindow(state, shown, 'project', 'leftBottom', 99), BUILTIN).leftBottom, ['terminal', 'problems', 'project']);
        assert.deepStrictEqual(arrangeStripes(moveToolWindow(state, shown, 'project', 'leftBottom', -3), BUILTIN).leftBottom, ['project', 'terminal', 'problems']);
    });

    it('keeps stored windows that are not shown right now', () => {
        const state = withState({ rightTop: ['plugin-x'] });
        const shown = arrangeStripes(state, BUILTIN);
        const moved = moveToolWindow(state, shown, 'project', 'rightTop', 0);
        assert.deepStrictEqual(moved.zones.rightTop, ['project', 'plugin-x']);
        assert.strictEqual(resolveZone(moved, 'plugin-x', 'leftTop'), 'rightTop');
    });

    it('round-trips through storage and rejects malformed data', () => {
        const state = moveToolWindow(createEmptyLayoutState(), arrangeStripes(createEmptyLayoutState(), BUILTIN), 'commit', 'rightTop', 0);
        assert.deepStrictEqual(parseLayoutState(JSON.parse(JSON.stringify(state))), state);
        assert.deepStrictEqual(parseLayoutState(undefined), createEmptyLayoutState());
        assert.deepStrictEqual(parseLayoutState({ version: 2, zones: {} }), createEmptyLayoutState());
        assert.deepStrictEqual(parseLayoutState('junk'), createEmptyLayoutState());
        const messy = parseLayoutState({ version: 1, zones: { leftTop: ['a', 3, '', 'a'], rightTop: ['a', 'b'], unknown: ['c'] } });
        assert.deepStrictEqual(messy.zones, { leftTop: ['a'], leftBottom: [], rightTop: ['b'], rightBottom: [] });
    });
});
