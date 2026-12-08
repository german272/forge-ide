import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { injectable } from '@theia/core/shared/inversify';
import { BackendApplicationContribution } from '@theia/core/lib/node/backend-application';
import { encodeLine, HookMethod, HookSnapshot, HookToHubMessage, LineDecoder } from '../../common/runtime/hook-protocol.js';

interface Pending {
    readonly resolve: (snapshot: HookSnapshot) => void;
    readonly reject: (error: Error) => void;
    readonly timer: ReturnType<typeof setTimeout>;
}

/** One plugin host's hook, connected over the socket. */
class HookConnection {
    protected nextId = 1;
    protected readonly pending = new Map<number, Pending>();

    constructor(readonly socket: net.Socket, readonly pid: number) { }

    request(method: HookMethod, seconds: number | undefined, timeoutMs: number): Promise<HookSnapshot> {
        return new Promise((resolve, reject) => {
            const id = this.nextId++;
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`The plugin host did not answer ${method} in ${timeoutMs} ms`));
            }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
            this.socket.write(encodeLine({ type: 'request', id, method, seconds }));
        });
    }

    answer(id: number, result: HookSnapshot | undefined, error: string | undefined): void {
        const pending = this.pending.get(id);
        if (!pending) {
            return;
        }
        this.pending.delete(id);
        clearTimeout(pending.timer);
        if (result) {
            pending.resolve(result);
        } else {
            pending.reject(new Error(error ?? 'No answer'));
        }
    }

    close(): void {
        for (const pending of this.pending.values()) {
            clearTimeout(pending.timer);
            pending.reject(new Error('The plugin host is gone'));
        }
        this.pending.clear();
    }
}

/**
 * Backend end of the Plugin Profiler (one per backend): a Unix socket the hooks of all plugin hosts connect
 * to. Each frontend connection gets a token (node/runtime/profiler-env-contribution.ts puts it in its plugin
 * host's env) and asks for its own plugin host only. The socket is created on the first plugin host start.
 */
@injectable()
export class PluginProfilerHub implements BackendApplicationContribution {

    protected server: net.Server | undefined;
    protected socketPath: string | undefined;
    protected readonly tokens = new Set<string>();
    protected readonly hooks = new Map<string, HookConnection>();
    protected readonly waiters = new Map<string, Array<() => void>>();

    newToken(): string {
        const token = randomBytes(16).toString('hex');
        this.tokens.add(token);
        return token;
    }

    /** Starts listening (once); returns the socket path for the plugin host env, undefined when it failed. */
    ensureListening(): string | undefined {
        if (this.socketPath) {
            return this.socketPath;
        }
        try {
            // Short path: Unix socket paths are limited to ~104 bytes on macOS.
            const socketPath = path.join(os.tmpdir(), `forge-pp-${process.pid}-${randomBytes(3).toString('hex')}.sock`);
            const server = net.createServer(socket => this.accept(socket));
            server.on('error', error => console.warn('Forge Plugin Profiler: socket error', error));
            server.listen(socketPath, () => {
                try {
                    fs.chmodSync(socketPath, 0o600);
                } catch {
                    // Best effort: the folder is per-user anyway.
                }
            });
            server.unref();
            this.server = server;
            this.socketPath = socketPath;
            return socketPath;
        } catch (error) {
            console.warn('Forge Plugin Profiler: could not listen', error);
            return undefined;
        }
    }

    isConnected(token: string): boolean {
        return this.hooks.has(token);
    }

    /** Asks the plugin host of `token`; waits up to `connectTimeoutMs` for its hook to connect. */
    async request(token: string, method: HookMethod, seconds: number | undefined, timeoutMs: number, connectTimeoutMs: number): Promise<{ snapshot: HookSnapshot; pid: number } | undefined> {
        let hook = this.hooks.get(token);
        if (!hook && connectTimeoutMs > 0) {
            await this.waitForHook(token, connectTimeoutMs);
            hook = this.hooks.get(token);
        }
        if (!hook) {
            return undefined;
        }
        const snapshot = await hook.request(method, seconds, timeoutMs);
        return { snapshot, pid: hook.pid };
    }

    onStop(): void {
        for (const hook of this.hooks.values()) {
            hook.close();
            hook.socket.destroy();
        }
        this.hooks.clear();
        this.server?.close();
        if (this.socketPath) {
            try {
                fs.unlinkSync(this.socketPath);
            } catch {
                // Already gone.
            }
        }
    }

    protected waitForHook(token: string, timeoutMs: number): Promise<void> {
        return new Promise(resolve => {
            const list = this.waiters.get(token) ?? [];
            const timer = setTimeout(done, timeoutMs);
            function done(): void {
                clearTimeout(timer);
                resolve();
            }
            list.push(done);
            this.waiters.set(token, list);
        });
    }

    protected accept(socket: net.Socket): void {
        socket.setEncoding('utf8');
        const decoder = new LineDecoder<HookToHubMessage>();
        let connection: HookConnection | undefined;
        let token: string | undefined;
        socket.on('data', (chunk: string) => {
            for (const message of decoder.push(chunk)) {
                if (message.type === 'hello' && !connection) {
                    if (!this.tokens.has(message.token)) {
                        socket.destroy();
                        return;
                    }
                    token = message.token;
                    connection = new HookConnection(socket, message.pid);
                    this.hooks.get(token)?.close();
                    this.hooks.set(token, connection);
                    const waiting = this.waiters.get(token) ?? [];
                    this.waiters.delete(token);
                    waiting.forEach(wake => wake());
                } else if (message.type === 'response' && connection) {
                    connection.answer(message.id, message.result, message.error);
                }
            }
        });
        socket.on('error', () => undefined);
        socket.on('close', () => {
            if (connection && token && this.hooks.get(token) === connection) {
                this.hooks.delete(token);
            }
            connection?.close();
        });
    }
}
