import type { UpdateState, UpdateStateKind } from './update-protocol.js';

/**
 * Allowed transitions of the updater (Electron main):
 *
 *     disabled                       (terminal: no feed configured / unsupported platform)
 *     idle | up-to-date | error | available ──check──▶ checking
 *     checking ──▶ up-to-date | available | error
 *     available ──download──▶ downloading ──▶ downloading (progress) | ready | error
 *     ready ──restartAndInstall──▶ (app quits) | error (the swap couldn't start)
 *
 * A check while downloading or ready is a no-op (it reports the current state).
 */
const TRANSITIONS: Readonly<Record<UpdateStateKind, readonly UpdateStateKind[]>> = {
    'disabled': [],
    'idle': ['checking'],
    'checking': ['up-to-date', 'available', 'error'],
    'up-to-date': ['checking'],
    'available': ['checking', 'downloading'],
    'downloading': ['downloading', 'ready', 'error'],
    'ready': ['error'],
    'error': ['checking']
};

export function canTransition(from: UpdateStateKind, to: UpdateStateKind): boolean {
    return TRANSITIONS[from].includes(to);
}

export function canCheck(state: UpdateState): boolean {
    return canTransition(state.kind, 'checking');
}

export function canDownload(state: UpdateState): boolean {
    return state.kind === 'available';
}

export class InvalidUpdateTransition extends Error {
    constructor(readonly from: UpdateStateKind, readonly to: UpdateStateKind) {
        super(`Updater: invalid transition ${from} → ${to}`);
        this.name = 'InvalidUpdateTransition';
    }
}

/** Holds the current state, enforces the transitions and notifies listeners. */
export class UpdateStateMachine {

    protected current: UpdateState;
    protected readonly listeners = new Set<(state: UpdateState) => void>();

    constructor(initial: UpdateState) {
        this.current = initial;
    }

    get state(): UpdateState {
        return this.current;
    }

    onChange(listener: (state: UpdateState) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** Moves to `next`; throws InvalidUpdateTransition for a transition the table doesn't allow. */
    set(next: UpdateState): void {
        if (!canTransition(this.current.kind, next.kind)) {
            throw new InvalidUpdateTransition(this.current.kind, next.kind);
        }
        this.current = next;
        for (const listener of [...this.listeners]) {
            try {
                listener(next);
            } catch (error) {
                console.error('Forge updater: state listener failed', error);
            }
        }
    }
}
