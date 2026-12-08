import * as assert from 'assert';
import { EventEmitter } from 'events';
import * as os from 'os';
import type { TerminalProcess } from '@theia/process/lib/node';
import type { ForgeTerminalClient, ShellEvent } from '../common/terminal-protocol.js';
import { ForgeTerminalBackend } from './forge-terminal-server.js';
import { ShellSession } from './shell-session.js';
import { WarmPool } from './warm-pool.js';

type Listener<T> = (event: T) => void;

/** The part of TerminalProcess a ShellSession uses; kill() exits right away. */
class FakeProcess {
    readonly pid: number;
    readonly output = Object.assign(new EventEmitter(), { dispose: () => undefined });
    killed = false;
    exited = false;
    protected readonly exitListeners: Array<Listener<{ code?: number; signal?: string }>> = [];

    constructor(readonly id: number) {
        this.pid = 1000 + id;
    }

    createOutputStream(): EventEmitter { return this.output; }
    onExit(listener: Listener<{ code?: number; signal?: string }>): { dispose(): void } { this.exitListeners.push(listener); return { dispose: () => undefined }; }
    onClose(): { dispose(): void } { return { dispose: () => undefined }; }
    onError(): { dispose(): void } { return { dispose: () => undefined }; }
    write(): void { /* not needed */ }
    resize(): void { /* not needed */ }
    kill(): void {
        this.killed = true;
        this.exit();
    }

    emitData(data: string): void { this.output.emit('data', data); }
    exit(): void {
        if (!this.exited) {
            this.exited = true;
            this.exitListeners.forEach(listener => listener({ code: 0 }));
        }
    }
}

interface SpawnRecord {
    readonly cwd: string;
    readonly pooled: boolean;
    readonly projectRoot?: string;
}

/** The real backend with shells replaced by fake processes (no pty, no integration scripts). */
class TestBackend extends ForgeTerminalBackend {

    readonly fakes: FakeProcess[] = [];
    protected nextId = 1;
    /** No refill delays. */
    protected override readonly pool = new WarmPool<ShellSession>({
        spawn: root => this.spawnSession({ cwd: root, pooled: true, projectRoot: root }),
        kill: session => session.kill(),
        isReady: session => session.ready
    }, {
        firstDelay: 0,
        refillDelay: 0,
        maxFailures: 3,
        setTimer: (callback, ms) => {
            const handle = setTimeout(callback, ms);
            return () => clearTimeout(handle);
        }
    });

    protected override async spawnSession(request: SpawnRecord): Promise<ShellSession> {
        const fake = new FakeProcess(this.nextId++);
        this.fakes.push(fake);
        const session = new ShellSession(fake as unknown as TerminalProcess,
            { shell: '/bin/zsh', integration: true, pooled: request.pooled, projectRoot: request.projectRoot },
            (source, event) => this.onSessionEvent(source, event));
        this.sessions.set(session.processId, session);
        return session;
    }

    fake(processId: number): FakeProcess {
        const fake = this.fakes.find(candidate => candidate.id === processId);
        assert.ok(fake, `no fake process ${processId}`);
        return fake;
    }

    session(processId: number): ShellSession | undefined {
        return this.sessions.get(processId);
    }

    dispose(): void {
        this.onStop();
        this.fakes.forEach(fake => fake.exit());
    }
}

function withClient(backend: TestBackend): ShellEvent[] {
    const events: ShellEvent[] = [];
    const client: ForgeTerminalClient = { onShellEvent: event => events.push(event), onScriptsChanged: () => undefined, onDependenciesChanged: () => undefined };
    backend.addClient(client);
    return events;
}

const tick = () => new Promise(resolve => setTimeout(resolve, 10));

describe('terminal backend (projects)', () => {

    let backend: TestBackend;
    let other: TestBackend | undefined;

    beforeEach(() => {
        backend = new TestBackend();
    });

    afterEach(() => {
        backend.dispose();
        other?.dispose();
        other = undefined;
    });

    it('has one random instance id per backend', async () => {
        other = new TestBackend();
        const id = await backend.getInstanceId();
        assert.ok(id.length > 0);
        assert.strictEqual(await backend.getInstanceId(), id);
        assert.notStrictEqual(await other.getInstanceId(), id);
    });

    it('kills only the shells of the closed project', async () => {
        const a1 = await backend.acquire({ cwd: '/p/a', projectRoot: '/p/a/' });
        const a2 = await backend.acquire({ cwd: '/p/a/src', projectRoot: '/p/a' });
        const b = await backend.acquire({ cwd: '/p/b', projectRoot: '/p/b' });
        const none = await backend.acquire({ cwd: '/p/a' });
        assert.strictEqual(backend.session(a1.processId)?.projectRoot, '/p/a', 'the root is normalized');
        assert.strictEqual(backend.session(none.processId)?.projectRoot, undefined);

        await backend.killProject('/p/a');
        assert.strictEqual(backend.fake(a1.processId).killed, true);
        assert.strictEqual(backend.fake(a2.processId).killed, true);
        assert.strictEqual(backend.fake(b.processId).killed, false);
        assert.strictEqual(backend.fake(none.processId).killed, false, 'a shell without a project is never killed by root');
        const states = await backend.getStates([a1.processId, b.processId]);
        assert.deepStrictEqual(states.map(state => [state.processId, state.alive]), [[a1.processId, false], [b.processId, true]]);
    });

    it('tells every client which project a finished command belongs to', async () => {
        const events = withClient(backend);
        const shell = await backend.acquire({ cwd: '/p/a', projectRoot: '/p/a' });
        const plain = await backend.acquire({ cwd: '/p/b' });
        backend.fake(shell.processId).emitData('\x1b]133;A\x07\x1b]633;E;make\x07\x1b]133;C\x07\x1b]133;D;2\x07');
        backend.fake(plain.processId).emitData('\x1b]133;A\x07\x1b]633;E;ls\x07\x1b]133;C\x07\x1b]133;D;0\x07');
        const finished = events.filter(event => event.kind === 'commandFinished');
        assert.deepStrictEqual(finished.map(event => ({ ...event, time: 0 })), [
            { processId: shell.processId, kind: 'commandFinished', exitCode: 2, time: 0, projectRoot: '/p/a' },
            { processId: plain.processId, kind: 'commandFinished', exitCode: 0, time: 0 }
        ]);
    });

    it('pool shells belong to the warmed root and move to the project that takes them; killProject releases the pool', async () => {
        const root = os.tmpdir();
        await backend.warm(root);
        await tick();
        const pooled = backend.fakes.map(fake => backend.session(fake.id)).filter((session): session is ShellSession => !!session?.pooled);
        assert.strictEqual(pooled.length, 2, 'one ready shell + one reserve');
        assert.ok(pooled.every(session => session.projectRoot === root));

        const taken = await backend.acquire({ cwd: root, projectRoot: '/p/other' });
        assert.strictEqual(taken.fromPool, true);
        assert.strictEqual(backend.session(taken.processId)?.projectRoot, '/p/other');

        // The pool refills; then the warmed project is closed.
        await tick();
        const idle = backend.fakes.filter(fake => backend.session(fake.id)?.pooled);
        assert.ok(idle.length > 0);
        await backend.killProject(root);
        assert.ok(idle.every(fake => fake.killed), 'idle pool shells are killed');
        assert.strictEqual(backend.fake(taken.processId).killed, false, 'the shell now belongs to another project');
        await tick();
        assert.ok(!backend.fakes.some(fake => backend.session(fake.id)?.pooled), 'the released root is not refilled');
    });
});
