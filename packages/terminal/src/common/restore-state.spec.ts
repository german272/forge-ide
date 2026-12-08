import * as assert from 'assert';
import { addTab, applyShellEvent, emptyModel, splitSession, type TerminalModel } from './terminal-model.js';
import { parsePersisted, parseRestoreState, restorableProcessIds, restoreModel, serializeModel } from './restore-state.js';
import type { ShellState } from './terminal-protocol.js';

function sampleModel(): TerminalModel {
    let model = addTab(emptyModel(), { cwd: '/p', processId: 1, shell: '/bin/zsh' }).model;
    model = splitSession(model, model.tabs[0].activeSessionId, 'horizontal', { cwd: '/p/api', processId: 2 }).model;
    model = addTab(model, { cwd: '/p', processId: 3, shell: '/bin/zsh' }).model;
    model = applyShellEvent(model, { processId: 3, kind: 'commandStarted', command: 'npm run dev', time: 0 }, { visibleTabId: undefined }).model;
    model = addTab(model, { cwd: '/p', processId: 4, name: 'build', scriptId: 'npm:package.json:build', command: 'npm run build' }).model;
    return model;
}

describe('terminal restore state', () => {

    it('round-trips through JSON', () => {
        const model = sampleModel();
        const state = serializeModel(model, { panelHeight: 320 });
        const parsed = parseRestoreState(JSON.parse(JSON.stringify(state)));
        assert.deepStrictEqual(parsed, JSON.parse(JSON.stringify(state)));
        assert.strictEqual(parsed?.panelHeight, 320);
        assert.strictEqual(parsed?.tabs.length, 3);
    });

    it('excludes adopted sessions', () => {
        const model = sampleModel();
        const excluded = model.tabs[2].activeSessionId;
        const state = serializeModel(model, { exclude: id => id === excluded });
        assert.strictEqual(state.tabs.length, 2);
        assert.ok(!state.sessions.some(session => session.id === excluded));
        assert.strictEqual(state.activeTabId, undefined, 'the active tab was excluded');
    });

    it('after an IDE restart respawns plain shells and greys out long commands and scripts', () => {
        const model = sampleModel();
        const restored = restoreModel(serializeModel(model));
        const [, dev, build] = restored.model.tabs;
        // Both panes of the split are plain idle shells: respawned in their cwd.
        assert.deepStrictEqual(restored.respawn, ['s2', 's3']);
        for (const id of restored.respawn) {
            assert.strictEqual(restored.model.sessions[id].processId, undefined);
            assert.strictEqual(restored.model.sessions[id].activity, 'idle');
        }
        assert.strictEqual(restored.model.sessions['s3'].cwd, '/p/api');
        const devSession = restored.model.sessions[dev.activeSessionId];
        assert.strictEqual(devSession.needsRestart, true);
        assert.strictEqual(devSession.activity, 'stopped');
        assert.strictEqual(devSession.command, 'npm run dev');
        const buildSession = restored.model.sessions[build.activeSessionId];
        assert.strictEqual(buildSession.needsRestart, true);
        assert.strictEqual(buildSession.kind, 'script');
        assert.strictEqual(build.name, 'build');
        assert.strictEqual(restored.model.activeTabId, model.activeTabId);
        // New ids do not collide with restored ones.
        const next = addTab(restored.model, { cwd: '/p', processId: 9 });
        assert.ok(!(next.value.session.id in restored.model.sessions));
        assert.ok(!restored.model.tabs.some(tab => tab.id === next.value.tab.id));
    });

    it('after a window reload re-attaches live processes', () => {
        const model = sampleModel();
        const alive = new Map<number, ShellState>([
            [1, { processId: 1, alive: true, ready: true, cwd: '/p/src' }],
            [3, { processId: 3, alive: true, ready: true, lastExitCode: 1 }],
            [4, { processId: 4, alive: true, ready: true, runningCommand: 'npm run build' }]
        ]);
        const restored = restoreModel(serializeModel(model), alive);
        const sessions = restored.model.sessions;
        assert.strictEqual(sessions['s2'].processId, 1);
        assert.strictEqual(sessions['s2'].cwd, '/p/src');
        assert.strictEqual(sessions['s5'].processId, 3);
        assert.strictEqual(sessions['s5'].activity, 'error', 'dev finished with an error during the reload');
        const build = restored.model.tabs[2].activeSessionId;
        assert.strictEqual(sessions[build].activity, 'running');
        assert.strictEqual(sessions[build].needsRestart, undefined);
        assert.deepStrictEqual(restored.respawn, ['s3'], 'process 2 is gone: respawn');
    });

    it('rejects or repairs broken data', () => {
        assert.strictEqual(parseRestoreState(undefined), undefined);
        assert.strictEqual(parseRestoreState({ version: 2, tabs: [], sessions: [] }), undefined);
        assert.strictEqual(parsePersisted({ state: 'x' }), undefined);
        const state = parseRestoreState({
            version: 1,
            activeTabId: 'missing',
            panelHeight: -5,
            sessions: [
                { id: 's1', kind: 'shell', activity: 'idle', cwd: '/p' },
                { id: 's2', kind: 'weird', activity: 'nope', cwd: '/p' },
                { id: 's3', cwd: '' }
            ],
            tabs: [
                { id: 't1', name: 'a', layout: { kind: 'split', orientation: 'vertical', children: [{ kind: 'leaf', sessionId: 's1' }, { kind: 'leaf', sessionId: 's3' }], sizes: [1, 1] } },
                { id: 't2', name: 'b', layout: { kind: 'leaf', sessionId: 's1' } },
                { id: 't3', name: 'c', layout: { kind: 'leaf', sessionId: 's2' }, activeSessionId: 'zzz', nameLocked: true },
                { id: 't4', layout: { kind: 'leaf', sessionId: 's2' } },
                'garbage'
            ]
        });
        assert.ok(state);
        assert.deepStrictEqual(state.tabs.map(tab => tab.id), ['t1', 't3']);
        assert.deepStrictEqual(state.tabs[0].layout, { kind: 'leaf', sessionId: 's1' }, 'unknown session dropped, split collapsed');
        assert.strictEqual(state.tabs[1].activeSessionId, 's2');
        assert.strictEqual(state.tabs[1].nameLocked, true);
        assert.strictEqual(state.sessions.find(session => session.id === 's2')?.kind, 'shell');
        assert.strictEqual(state.sessions.find(session => session.id === 's2')?.activity, 'idle');
        assert.strictEqual(state.activeTabId, undefined);
        assert.strictEqual(state.panelHeight, undefined);

        const persisted = parsePersisted({ state, backendId: 'b1', scriptOrder: ['a'], pinnedScripts: [1] });
        assert.strictEqual(persisted?.backendId, 'b1');
        assert.deepStrictEqual(persisted?.scriptOrder, ['a']);
        assert.strictEqual(persisted?.pinnedScripts, undefined);
        assert.strictEqual(parsePersisted({ state, backendId: 7 })?.backendId, undefined);
        assert.strictEqual(parsePersisted({ state, backendId: '' })?.backendId, undefined);
    });

    it('keeps process ids only for the backend instance that saved them', () => {
        const state = serializeModel(sampleModel());
        const saved = parsePersisted(JSON.parse(JSON.stringify({ state, backendId: 'b1' })));
        assert.ok(saved);
        assert.deepStrictEqual(restorableProcessIds(saved, 'b1'), [1, 2, 3, 4], 'same backend: a reload or a woken project view');
        assert.deepStrictEqual(restorableProcessIds(saved, 'b2'), [], 'the backend restarted');
        assert.deepStrictEqual(restorableProcessIds(saved, undefined), [], 'the current backend id is unknown');
        // Stage-3 data (window token, no backend id) never re-attaches.
        const legacy = parsePersisted(JSON.parse(JSON.stringify({ state, windowToken: 'w1' })));
        assert.ok(legacy);
        assert.strictEqual(legacy.backendId, undefined);
        assert.deepStrictEqual(restorableProcessIds(legacy, 'b1'), []);
    });
});
