import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { EMPTY_SESSION, SessionData, parseSession, serializeSession } from '../common/session-file.js';

/** Debounce of session.json and state.json writes. */
export const FORGE_HOME_WRITE_DELAY_MS = 1000;

type StateEntries = Record<string, unknown>;

/**
 * `~/.forge` (FORGE_HOME overrides it for tests and benchmarks):
 * - `session.json` — open tabs, active tab, recent projects;
 * - `projects/<id>/state.json` — the StorageService entries of a project's frontend.
 * Writes are debounced (1 s) and atomic (tmp + rename); `flushSync` writes everything pending (quit).
 */
export class ForgeHome {

    readonly baseDir: string;
    protected pendingSession: SessionData | undefined;
    protected sessionTimer: ReturnType<typeof setTimeout> | undefined;
    protected readonly states = new Map<string, StateEntries>();
    protected readonly stateLoads = new Map<string, Promise<StateEntries>>();
    protected readonly dirtyStates = new Set<string>();
    protected stateTimer: ReturnType<typeof setTimeout> | undefined;

    constructor(baseDir: string = process.env.FORGE_HOME || path.join(os.homedir(), '.forge')) {
        this.baseDir = baseDir;
    }

    get sessionPath(): string {
        return path.join(this.baseDir, 'session.json');
    }

    statePath(projectId: string): string {
        return path.join(this.baseDir, 'projects', safeSegment(projectId), 'state.json');
    }

    async readSession(): Promise<SessionData> {
        try {
            return parseSession(await fs.promises.readFile(this.sessionPath, 'utf8'));
        } catch {
            return EMPTY_SESSION;
        }
    }

    scheduleSession(session: SessionData): void {
        this.pendingSession = session;
        if (this.sessionTimer === undefined) {
            this.sessionTimer = setTimeout(() => {
                this.sessionTimer = undefined;
                this.writeSessionNow().catch(error => console.error('Forge: cannot write session.json', error));
            }, FORGE_HOME_WRITE_DELAY_MS);
        }
    }

    /** The project's stored StorageService entries ({} when none). */
    async readState(projectId: string): Promise<Readonly<StateEntries>> {
        return { ...await this.loadState(projectId) };
    }

    /** Merges entries into the project's state (`null` deletes a key); written with a debounce. */
    async updateState(projectId: string, entries: Readonly<Record<string, unknown>>): Promise<void> {
        const state = await this.loadState(projectId);
        for (const [key, value] of Object.entries(entries)) {
            if (value === null || value === undefined) {
                delete state[key];
            } else {
                state[key] = value;
            }
        }
        this.dirtyStates.add(projectId);
        if (this.stateTimer === undefined) {
            this.stateTimer = setTimeout(() => {
                this.stateTimer = undefined;
                this.writeStatesNow().catch(error => console.error('Forge: cannot write project state', error));
            }, FORGE_HOME_WRITE_DELAY_MS);
        }
    }

    /** Writes everything pending now, synchronously (window close, quit). */
    flushSync(session?: SessionData): void {
        if (session) {
            this.pendingSession = session;
        }
        clearTimeout(this.sessionTimer);
        this.sessionTimer = undefined;
        clearTimeout(this.stateTimer);
        this.stateTimer = undefined;
        if (this.pendingSession) {
            const data = this.pendingSession;
            this.pendingSession = undefined;
            this.tryWrite(() => writeFileAtomicSync(this.sessionPath, serializeSession(data)));
        }
        for (const projectId of [...this.dirtyStates]) {
            this.dirtyStates.delete(projectId);
            const state = this.states.get(projectId);
            if (state) {
                this.tryWrite(() => writeFileAtomicSync(this.statePath(projectId), JSON.stringify(state)));
            }
        }
    }

    protected async writeSessionNow(): Promise<void> {
        const data = this.pendingSession;
        this.pendingSession = undefined;
        if (data) {
            await writeFileAtomic(this.sessionPath, serializeSession(data));
        }
    }

    protected async writeStatesNow(): Promise<void> {
        const ids = [...this.dirtyStates];
        this.dirtyStates.clear();
        await Promise.all(ids.map(async projectId => {
            const state = this.states.get(projectId);
            if (state) {
                await writeFileAtomic(this.statePath(projectId), JSON.stringify(state));
            }
        }));
    }

    protected loadState(projectId: string): Promise<StateEntries> {
        const cached = this.states.get(projectId);
        if (cached) {
            return Promise.resolve(cached);
        }
        let loading = this.stateLoads.get(projectId);
        if (!loading) {
            loading = (async () => {
                let state: StateEntries = {};
                try {
                    const parsed: unknown = JSON.parse(await fs.promises.readFile(this.statePath(projectId), 'utf8'));
                    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
                        state = parsed as StateEntries;
                    }
                } catch {
                    // No state yet, or unreadable: start empty.
                }
                this.states.set(projectId, state);
                this.stateLoads.delete(projectId);
                return state;
            })();
            this.stateLoads.set(projectId, loading);
        }
        return loading;
    }

    protected tryWrite(write: () => void): void {
        try {
            write();
        } catch (error) {
            console.error('Forge: write failed', error);
        }
    }
}

/** Project ids are uuids; never let one escape the projects folder. */
function safeSegment(id: string): string {
    return id.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_') || '_';
}

let tmpCounter = 0;
/** Latest write per file: an async write that lost the race to a newer one is dropped. */
const writeSequence = new Map<string, number>();

function tmpPath(file: string): string {
    return `${file}.${process.pid}.${++tmpCounter}.tmp`;
}

function nextSequence(file: string): number {
    const sequence = (writeSequence.get(file) ?? 0) + 1;
    writeSequence.set(file, sequence);
    return sequence;
}

export async function writeFileAtomic(file: string, content: string): Promise<void> {
    const sequence = nextSequence(file);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const tmp = tmpPath(file);
    await fs.promises.writeFile(tmp, content, 'utf8');
    if (writeSequence.get(file) !== sequence) {
        await fs.promises.unlink(tmp).catch(() => undefined);
        return;
    }
    await fs.promises.rename(tmp, file);
}

export function writeFileAtomicSync(file: string, content: string): void {
    nextSequence(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = tmpPath(file);
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, file);
}
