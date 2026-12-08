import * as assert from 'assert';
import { EventEmitter } from 'events';
import type { TerminalProcess } from '@theia/process/lib/node';
import { PLAIN_READY_QUIET, SessionEvent, ShellSession } from './shell-session.js';

type Listener<T> = (event: T) => void;

/** The part of TerminalProcess a ShellSession uses. */
class FakeProcess {
    readonly id = 7;
    readonly pid = 4242;
    readonly written: string[] = [];
    readonly output = Object.assign(new EventEmitter(), { dispose: () => { this.outputDisposed = true; } });
    outputDisposed = false;
    killed = false;
    size: [number, number] | undefined;
    protected readonly exitListeners: Array<Listener<{ code?: number; signal?: string }>> = [];
    protected readonly closeListeners: Array<Listener<unknown>> = [];

    createOutputStream(): EventEmitter { return this.output; }
    onExit(listener: Listener<{ code?: number; signal?: string }>): { dispose(): void } { this.exitListeners.push(listener); return { dispose: () => undefined }; }
    onClose(listener: Listener<unknown>): { dispose(): void } { this.closeListeners.push(listener); return { dispose: () => undefined }; }
    onError(): { dispose(): void } { return { dispose: () => undefined }; }
    write(data: string): void { this.written.push(data); }
    resize(cols: number, rows: number): void { this.size = [cols, rows]; }
    kill(): void { this.killed = true; }

    emitData(data: string): void { this.output.emit('data', data); }
    exit(code?: number, signal?: string): void {
        this.exitListeners.forEach(listener => listener({ code, signal }));
        this.closeListeners.forEach(listener => listener({}));
    }
}

function create(integration: boolean) {
    const fake = new FakeProcess();
    const events: SessionEvent[] = [];
    const session = new ShellSession(fake as unknown as TerminalProcess, { shell: '/bin/zsh', integration, pooled: false },
        (_source, event) => events.push(event));
    return { fake, events, session };
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('terminal shell session', () => {

    it('becomes ready at the first prompt and types queued commands then', async () => {
        const { fake, events, session } = create(true);
        session.runCommand('npm run dev');
        assert.deepStrictEqual(fake.written, []);
        const ready = session.whenReady();
        fake.emitData('motd\r\n\x1b]7;file://h/work\x07\x1b]1');
        fake.emitData('33;A\x07$ \x1b]133;B\x07');
        await ready;
        assert.strictEqual(session.ready, true);
        assert.deepStrictEqual(fake.written, ['npm run dev\r']);
        assert.deepStrictEqual(events, [{ kind: 'cwd', cwd: '/work' }, { kind: 'prompt' }]);
        session.runCommand('ls');
        assert.deepStrictEqual(fake.written, ['npm run dev\r', 'ls\r']);
        session.kill();
        fake.exit(0);
    });

    it('tracks the running command, exit code and cwd', () => {
        const { fake, session } = create(true);
        fake.emitData('\x1b]133;A\x07\x1b]633;E;make\x07\x1b]133;C\x07');
        assert.deepStrictEqual(session.state, { processId: 7, alive: true, cwd: undefined, runningCommand: 'make', lastExitCode: undefined, ready: true });
        fake.emitData('\x1b]133;D;2\x07\x1b]7;file://h/tmp\x07\x1b]133;A\x07');
        assert.deepStrictEqual(session.state, { processId: 7, alive: true, cwd: '/tmp', runningCommand: undefined, lastExitCode: 2, ready: true });
        fake.exit(0);
    });

    it('becomes ready after quiet output without integration', async () => {
        const { fake, session } = create(false);
        session.runCommand('dir');
        fake.emitData('Microsoft Windows\r\nC:\\> ');
        assert.strictEqual(session.ready, false);
        await sleep(PLAIN_READY_QUIET + 50);
        assert.strictEqual(session.ready, true);
        assert.deepStrictEqual(fake.written, ['dir\r']);
        fake.exit(0);
    });

    it('reports exit, drops queued commands and releases its output reader', async () => {
        const { fake, events, session } = create(true);
        session.runCommand('never');
        const ready = session.whenReady();
        fake.exit(undefined, 'SIGHUP');
        await ready;
        assert.strictEqual(session.alive, false);
        assert.deepStrictEqual(events, [{ kind: 'exit', exitCode: undefined, signal: 'SIGHUP' }]);
        assert.deepStrictEqual(fake.written, []);
        assert.strictEqual(fake.outputDisposed, true);
        assert.strictEqual(fake.output.listenerCount('data'), 0);
        session.runCommand('ignored');
        session.kill();
        assert.deepStrictEqual(fake.written, []);
        assert.strictEqual(fake.killed, false);
    });

    it('resizes only with valid sizes', () => {
        const { fake, session } = create(true);
        session.resize(undefined, 30);
        session.resize(0, 30);
        assert.strictEqual(fake.size, undefined);
        session.resize(120, 30);
        assert.deepStrictEqual(fake.size, [120, 30]);
        fake.exit(0);
    });
});
