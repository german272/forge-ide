import * as assert from 'assert';
import type { UpdateState } from './update-protocol.js';
import { canCheck, canDownload, canTransition, InvalidUpdateTransition, UpdateStateMachine } from './update-state-machine.js';

describe('update state machine', () => {

    it('allows the happy path idle → checking → available → downloading → ready', () => {
        const machine = new UpdateStateMachine({ kind: 'idle' });
        const seen: string[] = [];
        machine.onChange(state => seen.push(state.kind));
        machine.set({ kind: 'checking' });
        machine.set({ kind: 'available', version: '1.0.1' });
        machine.set({ kind: 'downloading', version: '1.0.1', receivedBytes: 0 });
        machine.set({ kind: 'downloading', version: '1.0.1', receivedBytes: 10, totalBytes: 20 });
        machine.set({ kind: 'ready', version: '1.0.1' });
        assert.deepStrictEqual(seen, ['checking', 'available', 'downloading', 'downloading', 'ready']);
        assert.strictEqual(machine.state.kind, 'ready');
    });

    it('rejects transitions outside the table', () => {
        const machine = new UpdateStateMachine({ kind: 'idle' });
        assert.throws(() => machine.set({ kind: 'ready', version: '1' }), InvalidUpdateTransition);
        assert.throws(() => machine.set({ kind: 'downloading', version: '1', receivedBytes: 0 }), InvalidUpdateTransition);
        const disabled = new UpdateStateMachine({ kind: 'disabled', reason: 'x' });
        assert.throws(() => disabled.set({ kind: 'checking' }), InvalidUpdateTransition);
        assert.strictEqual(canTransition('checking', 'checking'), false);
        assert.strictEqual(canTransition('ready', 'checking'), false);
        assert.strictEqual(canTransition('error', 'checking'), true);
    });

    it('answers canCheck / canDownload', () => {
        const states: UpdateState[] = [
            { kind: 'disabled', reason: 'r' }, { kind: 'idle' }, { kind: 'checking' }, { kind: 'up-to-date', checkedAt: 1, currentVersion: '1' },
            { kind: 'available', version: '2' }, { kind: 'downloading', version: '2', receivedBytes: 1 }, { kind: 'ready', version: '2' },
            { kind: 'error', message: 'm' }
        ];
        assert.deepStrictEqual(states.filter(canCheck).map(s => s.kind), ['idle', 'up-to-date', 'available', 'error']);
        assert.deepStrictEqual(states.filter(canDownload).map(s => s.kind), ['available']);
    });

    it('keeps notifying when a listener throws, and unsubscribes', () => {
        const machine = new UpdateStateMachine({ kind: 'idle' });
        const seen: string[] = [];
        const originalError = console.error;
        console.error = () => undefined;
        try {
            machine.onChange(() => { throw new Error('boom'); });
            const off = machine.onChange(state => seen.push(state.kind));
            machine.set({ kind: 'checking' });
            off();
            machine.set({ kind: 'error', message: 'x' });
        } finally {
            console.error = originalError;
        }
        assert.deepStrictEqual(seen, ['checking']);
    });
});
