import * as assert from 'assert';
import {
    addTab, aggregateActivity, applyShellEvent, attachProcess, closeTab, emptyModel, hasRunningCommand, layoutSessionIds, neighbourTabId, orderScripts,
    removeSession, renameTab, scriptTab, sessionByProcess, setActiveTab, setBadge, setSplitSizes, splitSession, tabActivity, tabOfSession,
    type TerminalModel
} from './terminal-model.js';
import type { ProjectScript, ShellEvent } from './terminal-protocol.js';

const HIDDEN = { visibleTabId: undefined };

function withShell(model: TerminalModel = emptyModel(), processId = 1, cwd = '/p'): TerminalModel {
    return addTab(model, { cwd, processId, shell: '/bin/zsh' }).model;
}

function event(model: TerminalModel, value: ShellEvent, visibleTabId?: string): TerminalModel {
    return applyShellEvent(model, value, { visibleTabId }).model;
}

describe('terminal model', () => {

    it('adds tabs with fresh ids, auto names and activation', () => {
        let model = withShell();
        assert.strictEqual(model.tabs.length, 1);
        const [first] = model.tabs;
        assert.strictEqual(first.name, 'zsh');
        assert.strictEqual(first.nameLocked, false);
        assert.strictEqual(model.activeTabId, first.id);
        assert.strictEqual(model.sessions[first.activeSessionId].activity, 'idle');

        const second = addTab(model, { cwd: '/p', processId: 2, name: 'dev', scriptId: 'npm:package.json:dev', activate: false });
        model = second.model;
        assert.strictEqual(model.activeTabId, first.id);
        assert.strictEqual(second.value.tab.nameLocked, true);
        assert.strictEqual(second.value.session.kind, 'script');
        assert.notStrictEqual(second.value.tab.id, first.id);
        assert.notStrictEqual(second.value.session.id, first.activeSessionId);
        assert.strictEqual(scriptTab(model, 'npm:package.json:dev')?.id, second.value.tab.id);
    });

    it('closes tabs and moves the active tab to a neighbour', () => {
        let model = withShell(withShell(withShell(), 2), 3);
        const [a, b, c] = model.tabs.map(tab => tab.id);
        model = setActiveTab(model, b);
        const closed = closeTab(model, b);
        assert.deepStrictEqual(closed.value, [model.tabs[1].activeSessionId]);
        assert.strictEqual(closed.model.activeTabId, c);
        assert.strictEqual(closed.model.sessions[model.tabs[1].activeSessionId], undefined);
        const last = closeTab(setActiveTab(closed.model, c), c).model;
        assert.strictEqual(last.activeTabId, a);
        assert.strictEqual(closeTab(last, a).model.activeTabId, undefined);
    });

    it('splits sessions and closes panes; the last pane closes the tab', () => {
        let model = withShell();
        const tab = model.tabs[0];
        const s1 = tab.activeSessionId;
        const right = splitSession(model, s1, 'horizontal', { cwd: '/p', processId: 2 });
        model = right.model;
        const s2 = right.value!.id;
        assert.deepStrictEqual(model.tabs[0].layout, { kind: 'split', orientation: 'horizontal', children: [{ kind: 'leaf', sessionId: s1 }, { kind: 'leaf', sessionId: s2 }] });
        assert.strictEqual(model.tabs[0].activeSessionId, s2);

        // Same orientation: a sibling in the same split; other orientation: a nested split.
        model = splitSession(model, s1, 'horizontal', { cwd: '/p', processId: 3 }).model;
        const down = splitSession(model, s2, 'vertical', { cwd: '/p', processId: 4 });
        model = down.model;
        const ids = layoutSessionIds(model.tabs[0].layout);
        assert.strictEqual(ids.length, 4);
        assert.strictEqual(ids[ids.length - 1], down.value!.id);
        assert.strictEqual(tabOfSession(model, down.value!.id)?.id, tab.id);

        model = setSplitSizes(model, tab.id, [], [0.5, 0.25, 0.25]);
        const root = model.tabs[0].layout;
        assert.ok(root.kind === 'split' && root.sizes?.length === 3);

        for (const id of ids.slice(0, 3)) {
            const result = removeSession(model, id);
            assert.strictEqual(result.value.closedTabId, undefined);
            model = result.model;
        }
        assert.deepStrictEqual(model.tabs[0].layout, { kind: 'leaf', sessionId: down.value!.id });
        assert.strictEqual(model.tabs[0].activeSessionId, down.value!.id);
        const closed = removeSession(model, down.value!.id);
        assert.strictEqual(closed.value.closedTabId, tab.id);
        assert.strictEqual(closed.model.tabs.length, 0);
    });

    it('follows commands: running, then success / error until the next command', () => {
        let model = withShell();
        const tabId = model.tabs[0].id;
        const sessionId = model.tabs[0].activeSessionId;
        model = event(model, { processId: 1, kind: 'commandStarted', command: 'npm run dev', time: 1000 });
        assert.strictEqual(model.sessions[sessionId].activity, 'running');
        assert.strictEqual(model.tabs[0].name, 'dev');

        const finished = applyShellEvent(model, { processId: 1, kind: 'commandFinished', exitCode: 1, time: 13_000 }, HIDDEN);
        model = finished.model;
        assert.strictEqual(model.sessions[sessionId].activity, 'error');
        assert.deepStrictEqual(finished.value, { sessionId, tabId, command: 'npm run dev', exitCode: 1, durationMs: 12_000, badged: true });
        assert.strictEqual(model.tabs[0].badge, true);
        assert.strictEqual(model.tabs[0].name, 'dev', 'a failed command keeps its name');

        // The prompt after the command keeps ✕.
        model = event(model, { processId: 1, kind: 'prompt', time: 13_001 });
        assert.strictEqual(model.sessions[sessionId].activity, 'error');

        model = setBadge(model, tabId, false);
        model = event(model, { processId: 1, kind: 'commandStarted', command: 'ls', time: 20_000 });
        assert.strictEqual(model.tabs[0].name, 'ls');
        const quick = applyShellEvent(model, { processId: 1, kind: 'commandFinished', exitCode: 0, time: 20_050 }, { visibleTabId: tabId });
        model = quick.model;
        assert.strictEqual(model.sessions[sessionId].activity, 'success');
        assert.strictEqual(quick.value?.badged, false, 'the visible tab gets no badge');
        assert.strictEqual(model.tabs[0].badge, false);
        assert.strictEqual(model.tabs[0].name, 'zsh', 'a quick successful command gives the shell name back');

        model = event(model, { processId: 1, kind: 'commandStarted', command: 'false', time: 30_000 });
        model = event(model, { processId: 1, kind: 'commandFinished', exitCode: 1, time: 30_010 });
        assert.strictEqual(model.sessions[sessionId].activity, 'error');
        assert.strictEqual(model.tabs[0].name, 'zsh', 'a quick failed command gives the shell name back too');
    });

    it('treats Ctrl+C, bare prompts, cwd and exit', () => {
        let model = withShell();
        const sessionId = model.tabs[0].activeSessionId;
        model = event(model, { processId: 1, kind: 'commandStarted', command: 'yarn dev', time: 0 });
        const interrupted = applyShellEvent(model, { processId: 1, kind: 'commandFinished', exitCode: 130, time: 60_000 }, HIDDEN);
        assert.strictEqual(interrupted.model.sessions[sessionId].activity, 'idle');
        assert.strictEqual(interrupted.value?.badged, false);

        model = event(model, { processId: 1, kind: 'prompt', time: 1 });
        assert.strictEqual(model.sessions[sessionId].activity, 'idle', 'a prompt ends a running command without integration');

        model = event(model, { processId: 1, kind: 'cwd', cwd: '/p/src', time: 2 });
        assert.strictEqual(model.sessions[sessionId].cwd, '/p/src');

        model = event(model, { processId: 1, kind: 'exit', exitCode: 0, time: 3 });
        assert.strictEqual(model.sessions[sessionId].activity, 'stopped');
        assert.strictEqual(model.sessions[sessionId].processId, undefined);
        assert.strictEqual(sessionByProcess(model, 1), undefined);

        // Unknown processes are ignored.
        assert.strictEqual(event(model, { processId: 99, kind: 'prompt', time: 4 }), model);

        model = attachProcess(model, sessionId, 7, '/bin/bash');
        assert.strictEqual(model.sessions[sessionId].activity, 'idle');
        assert.strictEqual(model.tabs[0].name, 'bash');
    });

    it('reports an exit while a command runs as a finished command', () => {
        let model = addTab(emptyModel(), { cwd: '/p', processId: 5, name: 'build', scriptId: 'x' }).model;
        model = event(model, { processId: 5, kind: 'commandStarted', command: 'npm run build', time: 0 });
        const result = applyShellEvent(model, { processId: 5, kind: 'exit', exitCode: 2, time: 500 }, HIDDEN);
        assert.strictEqual(result.value?.exitCode, 2);
        assert.strictEqual(result.model.sessions[model.tabs[0].activeSessionId].activity, 'stopped');
        assert.strictEqual(result.model.tabs[0].name, 'build');
    });

    it('aggregates tab activity: error > running > success > idle > stopped', () => {
        assert.strictEqual(aggregateActivity(['idle', 'running', 'success']), 'running');
        assert.strictEqual(aggregateActivity(['running', 'error']), 'error');
        assert.strictEqual(aggregateActivity(['stopped', 'idle']), 'idle');
        assert.strictEqual(aggregateActivity([]), 'stopped');
        let model = withShell();
        model = splitSession(model, model.tabs[0].activeSessionId, 'vertical', { cwd: '/p', processId: 2 }).model;
        model = event(model, { processId: 2, kind: 'commandStarted', command: 'make', time: 0 });
        assert.strictEqual(tabActivity(model, model.tabs[0].id), 'running');
        assert.strictEqual(tabActivity(model, 'nope'), 'stopped');
    });

    it('renames, pins and unpins names', () => {
        let model = withShell();
        const tabId = model.tabs[0].id;
        model = renameTab(model, tabId, '  api  ');
        assert.strictEqual(model.tabs[0].name, 'api');
        assert.strictEqual(model.tabs[0].nameLocked, true);
        model = event(model, { processId: 1, kind: 'commandStarted', command: 'npm run dev', time: 0 });
        assert.strictEqual(model.tabs[0].name, 'api', 'a pinned name does not follow commands');
        model = renameTab(model, tabId, '');
        assert.strictEqual(model.tabs[0].name, 'dev');
        assert.strictEqual(model.tabs[0].nameLocked, false);
    });

    it('cycles through tabs', () => {
        let model = withShell(withShell(withShell(), 2), 3);
        const [a, b, c] = model.tabs.map(tab => tab.id);
        model = setActiveTab(model, a);
        assert.strictEqual(neighbourTabId(model, 1), b);
        assert.strictEqual(neighbourTabId(model, -1), c);
        assert.strictEqual(neighbourTabId(setActiveTab(model, c), 1), a);
        assert.strictEqual(neighbourTabId(emptyModel(), 1), undefined);
    });

    it('orders scripts: pinned, saved order, then discovery order', () => {
        const script = (name: string): ProjectScript => ({ id: name, name, command: `npm run ${name}`, source: 'npm', cwd: '/p', longRunning: false });
        const scripts = ['dev', 'build', 'test', 'lint'].map(script);
        assert.deepStrictEqual(orderScripts(scripts, ['test', 'dev'], ['lint']).map(s => s.id), ['lint', 'test', 'dev', 'build']);
        assert.deepStrictEqual(orderScripts(scripts, [], []).map(s => s.id), ['dev', 'build', 'test', 'lint']);
    });

    it('reports whether a command is running in any session', () => {
        let model = withShell(withShell(), 2);
        assert.strictEqual(hasRunningCommand(model), false);
        model = applyShellEvent(model, { processId: 2, kind: 'commandStarted', command: 'npm run dev', time: 0 }, HIDDEN).model;
        assert.strictEqual(hasRunningCommand(model), true);
        model = applyShellEvent(model, { processId: 2, kind: 'commandFinished', exitCode: 1, time: 10 }, HIDDEN).model;
        assert.strictEqual(hasRunningCommand(model), false);
    });
});
