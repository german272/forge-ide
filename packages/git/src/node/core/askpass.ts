import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

/** Asks the user (through the frontend that started the command); undefined = cancelled. */
export type AskpassPrompter = (prompt: string) => Promise<string | undefined>;

export interface AskpassSession {
    /** Environment for the git command. */
    readonly env: Readonly<Record<string, string>>;
    /** The user cancelled a prompt (or a background command needed credentials). */
    readonly cancelled: boolean;
    dispose(): void;
}

interface TokenEntry {
    readonly prompter: AskpassPrompter | undefined;
    readonly onPrompt?: (prompt: string, answered: boolean) => void;
    cancelled: boolean;
}

/** 5 minutes for the user to answer. */
export const ASKPASS_TIMEOUT_MS = 5 * 60 * 1000;

/** Hide the input for passwords, passphrases, tokens and PINs. */
export function isSecretPrompt(prompt: string): boolean {
    return /password|passphrase|token|pin\b|secret/i.test(prompt);
}

/** The script git / ssh run: forwards the prompt to the backend over a unix socket, prints the answer. */
export const ASKPASS_MAIN_SOURCE = `'use strict';
const net = require('net');
const socketPath = process.env.FORGE_ASKPASS_SOCKET;
const token = process.env.FORGE_ASKPASS_TOKEN;
if (!socketPath || !token) {
    process.exit(1);
}
const socket = net.connect(socketPath);
let data = '';
socket.setEncoding('utf8');
socket.on('connect', () => socket.write(JSON.stringify({ token, prompt: process.argv[2] || '' }) + '\\n'));
socket.on('data', chunk => { data += chunk; });
socket.on('error', () => process.exit(1));
socket.on('close', () => {
    let reply;
    try { reply = JSON.parse(data); } catch { process.exit(1); }
    if (!reply || reply.ok !== true || typeof reply.value !== 'string') {
        process.exit(1);
    }
    process.stdout.write(reply.value + '\\n', () => process.exit(0));
});
`;

function shellQuote(value: string): string {
    return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Askpass for git and ssh without touching the user's git config: at start it writes `askpass.sh` and
 * `askpass-main.cjs` into a private (0700) temp folder and listens on a unix socket there. Each network
 * command gets its own token; the token tells which frontend to ask. Passwords pass through and are never
 * stored.
 */
export class AskpassServer {

    protected dir: string | undefined;
    protected server: net.Server | undefined;
    protected readonly tokens = new Map<string, TokenEntry>();
    protected starting: Promise<void> | undefined;

    constructor(protected readonly nodeExecutable: string = process.execPath, protected readonly timeoutMs: number = ASKPASS_TIMEOUT_MS) { }

    get scriptPath(): string | undefined {
        return this.dir ? path.join(this.dir, 'askpass.sh') : undefined;
    }

    get socketPath(): string | undefined {
        return this.dir ? path.join(this.dir, 'askpass.sock') : undefined;
    }

    start(): Promise<void> {
        if (!this.starting) {
            this.starting = this.doStart();
        }
        return this.starting;
    }

    protected async doStart(): Promise<void> {
        const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'forge-askpass-'));
        await fs.promises.chmod(dir, 0o700);
        const main = path.join(dir, 'askpass-main.cjs');
        await fs.promises.writeFile(main, ASKPASS_MAIN_SOURCE, { mode: 0o600 });
        const script = `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${shellQuote(this.nodeExecutable)} ${shellQuote(main)} "$@"\n`;
        await fs.promises.writeFile(path.join(dir, 'askpass.sh'), script, { mode: 0o700 });
        this.dir = dir;
        const server = net.createServer(socket => this.handle(socket));
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(path.join(dir, 'askpass.sock'), () => {
                server.off('error', reject);
                resolve();
            });
        });
        server.on('error', error => console.error('Forge git: askpass server error', error));
        server.unref();
        this.server = server;
    }

    /**
     * A token for one command. `prompter` undefined (background command) = every prompt is answered
     * with a cancel right away.
     */
    async createSession(prompter: AskpassPrompter | undefined, onPrompt?: (prompt: string, answered: boolean) => void): Promise<AskpassSession> {
        await this.start();
        const token = randomBytes(24).toString('hex');
        const entry: TokenEntry = { prompter, onPrompt, cancelled: false };
        this.tokens.set(token, entry);
        const script = this.scriptPath!;
        const env: Record<string, string> = {
            GIT_ASKPASS: script,
            SSH_ASKPASS: script,
            SSH_ASKPASS_REQUIRE: 'force',
            GIT_TERMINAL_PROMPT: '0',
            FORGE_ASKPASS_SOCKET: this.socketPath!,
            FORGE_ASKPASS_TOKEN: token
        };
        const tokens = this.tokens;
        return {
            env,
            get cancelled(): boolean {
                return entry.cancelled;
            },
            dispose: () => {
                tokens.delete(token);
            }
        };
    }

    protected handle(socket: net.Socket): void {
        let data = '';
        let handled = false;
        socket.setEncoding('utf8');
        socket.on('error', () => undefined);
        socket.on('data', chunk => {
            data += chunk;
            const newline = data.indexOf('\n');
            if (newline < 0 || handled) {
                if (data.length > 64 * 1024) {
                    socket.destroy();
                }
                return;
            }
            handled = true;
            let request: { token?: unknown; prompt?: unknown };
            try {
                request = JSON.parse(data.substring(0, newline)) as { token?: unknown; prompt?: unknown };
            } catch {
                socket.end(JSON.stringify({ ok: false }));
                return;
            }
            this.answer(request).then(value => {
                socket.end(JSON.stringify(value === undefined ? { ok: false } : { ok: true, value }));
            }, () => socket.end(JSON.stringify({ ok: false })));
        });
    }

    protected async answer(request: { token?: unknown; prompt?: unknown }): Promise<string | undefined> {
        const entry = typeof request.token === 'string' ? this.tokens.get(request.token) : undefined;
        const prompt = typeof request.prompt === 'string' ? request.prompt : '';
        if (!entry) {
            return undefined;
        }
        if (!entry.prompter || entry.cancelled) {
            entry.cancelled = true;
            entry.onPrompt?.(prompt, false);
            return undefined;
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<undefined>(resolve => {
            timer = setTimeout(() => resolve(undefined), this.timeoutMs);
        });
        try {
            const value = await Promise.race([entry.prompter(prompt), timeout]);
            if (value === undefined) {
                entry.cancelled = true;
            }
            entry.onPrompt?.(prompt, value !== undefined);
            return value;
        } finally {
            clearTimeout(timer);
        }
    }

    dispose(): void {
        this.server?.close();
        this.server = undefined;
        this.tokens.clear();
        if (this.dir) {
            try {
                fs.rmSync(this.dir, { recursive: true, force: true });
            } catch {
                // Temp folder: the OS cleans it eventually.
            }
            this.dir = undefined;
        }
        this.starting = undefined;
    }
}
