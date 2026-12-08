import type { TerminalProcess } from '@theia/process/lib/node';
import { OscParser, ParsedShellEvent } from '../common/osc-parser.js';
import type { ShellState } from '../common/terminal-protocol.js';

/** Ready fallback for shells with integration whose first prompt mark never arrives (rc does `exec tmux`…). */
export const INTEGRATION_READY_TIMEOUT = 5000;
/** Shells without integration are ready once their output has been quiet this long… */
export const PLAIN_READY_QUIET = 250;
/** …or after this long at most. */
export const PLAIN_READY_TIMEOUT = 2000;

export type SessionEvent = ParsedShellEvent | { readonly kind: 'exit'; readonly exitCode: number | undefined; readonly signal?: string };

export interface ShellSessionOptions {
    readonly shell: string;
    readonly integration: boolean;
    /** Idle in the warm pool: its events are not sent to the frontend. */
    readonly pooled: boolean;
    /** Normalized root of the project the shell belongs to (pool shells: the warmed root). */
    readonly projectRoot?: string;
}

/**
 * One shell process: taps its output (an own reader of the process ring buffer, so the frontend's
 * reader gets everything), parses the integration sequences, tracks the state, types commands once the
 * shell is ready.
 */
export class ShellSession {

    readonly processId: number;
    readonly pid: number;
    readonly shell: string;
    readonly integration: boolean;
    pooled: boolean;
    /** Project the shell belongs to; reassigned when a pool shell is taken by a project. */
    projectRoot: string | undefined;

    protected readyFlag = false;
    protected aliveFlag = true;
    protected cwd: string | undefined;
    protected runningCommand: string | undefined;
    protected lastExitCode: number | undefined;

    protected readonly parser = new OscParser();
    protected readonly pendingCommands: string[] = [];
    protected readonly readyCallbacks: Array<() => void> = [];
    protected quietTimer: ReturnType<typeof setTimeout> | undefined;
    protected readyTimer: ReturnType<typeof setTimeout> | undefined;
    protected readonly disposeOutput: () => void;

    constructor(
        protected readonly process: TerminalProcess,
        options: ShellSessionOptions,
        protected readonly listener: (session: ShellSession, event: SessionEvent) => void
    ) {
        this.processId = process.id;
        this.pid = process.pid;
        this.shell = options.shell;
        this.integration = options.integration;
        this.pooled = options.pooled;
        this.projectRoot = options.projectRoot;

        const output = process.createOutputStream();
        const onData = (chunk: string | Buffer) => this.onData(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
        output.on('data', onData);
        const closeListener = process.onClose(() => this.disposeOutput());
        this.disposeOutput = () => {
            output.off('data', onData);
            output.dispose();
            closeListener.dispose();
        };
        process.onExit(event => this.onExit(event.code ?? undefined, event.signal ?? undefined));
        process.onError(() => this.onExit(undefined, undefined));

        this.readyTimer = setTimeout(() => this.markReady(), this.integration ? INTEGRATION_READY_TIMEOUT : PLAIN_READY_TIMEOUT);
    }

    get ready(): boolean {
        return this.readyFlag;
    }

    get alive(): boolean {
        return this.aliveFlag;
    }

    get currentCwd(): string | undefined {
        return this.cwd;
    }

    get state(): ShellState {
        return {
            processId: this.processId,
            alive: this.aliveFlag,
            cwd: this.cwd,
            runningCommand: this.runningCommand,
            lastExitCode: this.lastExitCode,
            ready: this.readyFlag
        };
    }

    /** Types the command line followed by Enter once the shell is ready. */
    runCommand(command: string): void {
        if (!this.aliveFlag) {
            return;
        }
        if (this.readyFlag) {
            this.process.write(`${command}\r`);
        } else {
            this.pendingCommands.push(command);
        }
    }

    write(data: string): void {
        if (this.aliveFlag) {
            this.process.write(data);
        }
    }

    resize(cols: number | undefined, rows: number | undefined): void {
        if (this.aliveFlag && cols && rows && cols > 0 && rows > 0) {
            this.process.resize(cols, rows);
        }
    }

    kill(): void {
        if (this.aliveFlag) {
            this.process.kill();
        }
    }

    /** Resolves when the shell is ready (immediately if it is). */
    whenReady(): Promise<void> {
        if (this.readyFlag || !this.aliveFlag) {
            return Promise.resolve();
        }
        return new Promise(resolve => this.readyCallbacks.push(resolve));
    }

    protected onData(chunk: string): void {
        if (!this.readyFlag && !this.integration) {
            if (this.quietTimer) {
                clearTimeout(this.quietTimer);
            }
            this.quietTimer = setTimeout(() => this.markReady(), PLAIN_READY_QUIET);
        }
        for (const event of this.parser.feed(chunk)) {
            switch (event.kind) {
                case 'prompt':
                    this.runningCommand = undefined;
                    break;
                case 'commandStarted':
                    this.runningCommand = event.command;
                    break;
                case 'commandFinished':
                    this.runningCommand = undefined;
                    this.lastExitCode = event.exitCode;
                    break;
                case 'cwd':
                    this.cwd = event.cwd;
                    break;
            }
            this.listener(this, event);
            if (event.kind === 'prompt') {
                this.markReady();
            }
        }
    }

    protected markReady(): void {
        if (this.readyFlag || !this.aliveFlag) {
            return;
        }
        this.readyFlag = true;
        this.clearTimers();
        for (const command of this.pendingCommands.splice(0)) {
            this.process.write(`${command}\r`);
        }
        for (const callback of this.readyCallbacks.splice(0)) {
            callback();
        }
    }

    protected onExit(exitCode: number | undefined, signal: string | undefined): void {
        if (!this.aliveFlag) {
            return;
        }
        this.aliveFlag = false;
        this.runningCommand = undefined;
        this.clearTimers();
        this.pendingCommands.length = 0;
        for (const callback of this.readyCallbacks.splice(0)) {
            callback();
        }
        this.listener(this, signal !== undefined ? { kind: 'exit', exitCode, signal } : { kind: 'exit', exitCode });
    }

    protected clearTimers(): void {
        if (this.quietTimer) {
            clearTimeout(this.quietTimer);
            this.quietTimer = undefined;
        }
        if (this.readyTimer) {
            clearTimeout(this.readyTimer);
            this.readyTimer = undefined;
        }
    }
}
