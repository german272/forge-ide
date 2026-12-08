/**
 * The Plugin Profiler inside a plugin host process (see docs/stage7-design.md, «Plugin Profiler»):
 * - `Module._load` interception of each plugin's main module → load time;
 * - a Proxy on the module exports wraps `activate` → activation wall time, CPU, heap growth, errors;
 * - `node:inspector` sampling CPU profile on demand, attributed to plugins by script folder;
 * - a Unix socket to the backend (newline-delimited JSON), identified by the connection token.
 *
 * Rule: the hook never changes plugin behaviour. Every piece of its own logic is wrapped so that an error
 * in it falls back to the original code path; plugin errors pass through untouched.
 * CommonJS bundle (lib/backend/forge-plugin-profiler-hook.cjs): no `import.meta` here.
 */
import * as fs from 'node:fs';
import * as inspector from 'node:inspector';
import Module from 'node:module';
import * as net from 'node:net';
import * as path from 'node:path';
import { isMainThread } from 'node:worker_threads';
import { ActivationRecords, errorMessage, PluginMainInfo, ResourceSample, unversionedPluginId } from '../common/runtime/activation-records.js';
import { attributeCpuProfile, CpuProfileData } from '../common/runtime/cpu-attribution.js';
import {
    encodeLine, HookRequest, HookResponse, HookSnapshot, HubToHookMessage, LineDecoder,
    PROFILER_HOOK_ENV, PROFILER_SOCKET_ENV, PROFILER_TOKEN_ENV
} from '../common/runtime/hook-protocol.js';
import { withoutRequire } from '../common/runtime/node-options.js';
import type { PluginCpuProfile } from '../common/profiler-protocol.js';

interface ParentModule {
    readonly filename?: string | null;
}

type ModuleLoad = (this: unknown, request: string, parent: ParentModule | null | undefined, isMain: boolean, ...rest: unknown[]) => unknown;

interface ModuleInternals {
    _load: ModuleLoad;
    _resolveFilename(request: string, parent: ParentModule | null | undefined, isMain?: boolean): string;
}

interface PluginManifest {
    readonly name?: unknown;
    readonly publisher?: unknown;
    readonly version?: unknown;
    readonly main?: unknown;
    readonly engines?: Record<string, unknown>;
    readonly theiaPlugin?: { readonly backend?: unknown };
}

const MAX_PACKAGE_DEPTH = 8;
const CONNECT_ATTEMPTS = 40;
const CONNECT_RETRY_MS = 250;
const MB = 1024 * 1024;

const round1 = (value: number): number => Math.round(value * 10) / 10;

function isThenable(value: unknown): value is PromiseLike<unknown> {
    return (typeof value === 'object' || typeof value === 'function') && value !== null
        && typeof (value as { then?: unknown }).then === 'function';
}

export class PluginHostProfiler {

    protected readonly records = new ActivationRecords();
    protected readonly mainCache = new Map<string, PluginMainInfo | null>();
    protected readonly manifestCache = new Map<string, PluginManifest | null>();
    protected overheadMs = 0;
    protected socket: net.Socket | undefined;
    protected connectAttempts = 0;
    protected lastCpuProfile: PluginCpuProfile | undefined;
    protected recording: Promise<void> | undefined;

    constructor(protected readonly token: string, protected readonly socketPath: string) { }

    install(): void {
        const internals = Module as unknown as ModuleInternals;
        const originalLoad = internals._load;
        if (typeof originalLoad !== 'function') {
            return;
        }
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const profiler = this;
        internals._load = function (this: unknown, request: string, parent: ParentModule | null | undefined, isMain: boolean, ...rest: unknown[]): unknown {
            const info = profiler.matchPluginMain(internals, request, parent, isMain);
            if (!info) {
                return originalLoad.call(this, request, parent, isMain, ...rest);
            }
            return profiler.loadPluginMain(info, () => originalLoad.call(this, request, parent, isMain, ...rest));
        };
        this.connect();
    }

    addOverhead(ms: number): void {
        this.overheadMs += ms;
    }

    /** Time spent in our own code (added up around every hook entry point). */
    protected measured<T>(fallback: T, work: () => T): T {
        const start = performance.now();
        try {
            return work();
        } catch {
            return fallback;
        } finally {
            this.overheadMs += performance.now() - start;
        }
    }

    protected sample(): ResourceSample {
        const cpu = process.cpuUsage();
        return { time: performance.now(), cpuMs: (cpu.user + cpu.system) / 1000, heapBytes: process.memoryUsage().heapUsed };
    }

    protected cpuMs(): number {
        const cpu = process.cpuUsage();
        return (cpu.user + cpu.system) / 1000;
    }

    /** A plugin's main module required by the plugin host (absolute path from Theia's dynamicRequire). */
    matchPluginMain(internals: ModuleInternals, request: string, parent: ParentModule | null | undefined, isMain: boolean): PluginMainInfo | undefined {
        if (typeof request !== 'string' || !path.isAbsolute(request)) {
            return undefined;
        }
        return this.measured<PluginMainInfo | undefined>(undefined, () => {
            const parentFile = parent?.filename;
            // A plugin requiring its own files by absolute path is not a plugin load.
            if (typeof parentFile === 'string' && this.records.isInsidePluginFolder(parentFile)) {
                return undefined;
            }
            const cached = this.mainCache.get(request);
            if (cached !== undefined) {
                return cached ?? undefined;
            }
            const info = this.identify(internals, request, parent, isMain);
            this.mainCache.set(request, info ?? null);
            return info;
        });
    }

    protected identify(internals: ModuleInternals, request: string, parent: ParentModule | null | undefined, isMain: boolean): PluginMainInfo | undefined {
        let filename: string;
        try {
            filename = internals._resolveFilename(request, parent, isMain);
        } catch {
            return undefined;
        }
        let dir = path.dirname(filename);
        for (let depth = 0; depth < MAX_PACKAGE_DEPTH; depth++) {
            const manifest = this.readManifest(path.join(dir, 'package.json'));
            const engines = manifest?.engines;
            if (manifest && engines && (engines.vscode !== undefined || engines.theiaPlugin !== undefined)) {
                const isVsCode = engines.vscode !== undefined;
                const main = isVsCode ? manifest.main : manifest.theiaPlugin?.backend;
                if (typeof main !== 'string' || typeof manifest.name !== 'string') {
                    return undefined;
                }
                let mainFile: string;
                try {
                    mainFile = internals._resolveFilename(path.resolve(dir, main), parent, isMain);
                } catch {
                    return undefined;
                }
                if (mainFile !== filename) {
                    return undefined;
                }
                const publisher = typeof manifest.publisher === 'string' ? manifest.publisher : undefined;
                return {
                    id: unversionedPluginId(publisher, manifest.name),
                    version: typeof manifest.version === 'string' ? manifest.version : undefined,
                    folder: dir,
                    startMethod: isVsCode ? 'activate' : 'start'
                };
            }
            const up = path.dirname(dir);
            if (up === dir) {
                break;
            }
            dir = up;
        }
        return undefined;
    }

    protected readManifest(file: string): PluginManifest | undefined {
        const cached = this.manifestCache.get(file);
        if (cached !== undefined) {
            return cached ?? undefined;
        }
        let manifest: PluginManifest | null = null;
        try {
            const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (value && typeof value === 'object' && !Array.isArray(value)) {
                manifest = value as PluginManifest;
            }
        } catch {
            manifest = null;
        }
        this.manifestCache.set(file, manifest);
        return manifest ?? undefined;
    }

    protected loadPluginMain(info: PluginMainInfo, load: () => unknown): unknown {
        this.measured(undefined, () => this.records.beginLoad(info, this.sample()));
        let exports: unknown;
        try {
            exports = load();
        } catch (error) {
            this.measured(undefined, () => this.records.loadFailed(info.id, this.sample(), error));
            throw error;
        }
        return this.measured(exports, () => this.wrapExports(info, exports));
    }

    /** Returns the exports themselves, or a transparent Proxy whose start method is timed. */
    protected wrapExports(info: PluginMainInfo, exports: unknown): unknown {
        const isObject = (typeof exports === 'object' || typeof exports === 'function') && exports !== null;
        const start: unknown = isObject ? Reflect.get(exports as object, info.startMethod) : undefined;
        if (typeof start !== 'function') {
            this.records.loadSucceeded(info.id, this.sample(), false);
            return exports;
        }
        this.records.loadSucceeded(info.id, this.sample(), true);
        const target = exports as object;
        const descriptor = Object.getOwnPropertyDescriptor(target, info.startMethod);
        if (descriptor && 'value' in descriptor && descriptor.configurable === false && descriptor.writable === false) {
            // A Proxy may not report another value for a frozen property: time the load only.
            return exports;
        }
        const wrapped = this.wrapStart(info.id, start as (...args: unknown[]) => unknown);
        return new Proxy(target, {
            get(object, property) {
                const value: unknown = Reflect.get(object, property, object);
                return property === info.startMethod && value === start ? wrapped : value;
            }
        });
    }

    protected wrapStart(id: string, start: (...args: unknown[]) => unknown): (...args: unknown[]) => unknown {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const profiler = this;
        return function (this: unknown, ...args: unknown[]): unknown {
            profiler.measured(undefined, () => profiler.records.activateStarted(id, profiler.sample()));
            let result: unknown;
            try {
                result = start.apply(this, args);
            } catch (error) {
                profiler.measured(undefined, () => profiler.records.activateSettled(id, profiler.sample(), error, true));
                throw error;
            }
            profiler.measured(undefined, () => {
                profiler.records.activateReturned(id, profiler.cpuMs());
                if (isThenable(result)) {
                    // Observe without changing what the plugin host awaits: the original value is returned.
                    result.then(
                        () => profiler.measured(undefined, () => profiler.records.activateSettled(id, profiler.sample())),
                        error => profiler.measured(undefined, () => profiler.records.activateSettled(id, profiler.sample(), error, true))
                    );
                } else {
                    profiler.records.activateSettled(id, profiler.sample());
                }
            });
            return result;
        };
    }

    snapshot(): HookSnapshot {
        const memory = process.memoryUsage();
        return {
            pid: process.pid,
            uptimeMs: round1(performance.now()),
            startedAtEpochMs: round1(performance.timeOrigin),
            heapUsedMb: round1(memory.heapUsed / MB),
            rssMb: round1(memory.rss / MB),
            hookOverheadMs: round1(this.overheadMs),
            plugins: this.records.snapshot(),
            lastCpuProfile: this.lastCpuProfile
        };
    }

    /** Sampling CPU profile of this process for `seconds`, attributed to the plugins loaded so far. */
    async recordCpuProfile(seconds: number): Promise<void> {
        if (this.recording) {
            return this.recording;
        }
        const durationMs = Math.min(60, Math.max(1, seconds)) * 1000;
        const recording = this.doRecordCpuProfile(durationMs);
        this.recording = recording;
        try {
            await recording;
        } finally {
            this.recording = undefined;
        }
    }

    protected async doRecordCpuProfile(durationMs: number): Promise<void> {
        const session = new inspector.Session();
        const post = (method: string, params?: object): Promise<unknown> => new Promise((resolve, reject) => {
            session.post(method, params ?? {}, (error: Error | null, result?: unknown) => error ? reject(error) : resolve(result));
        });
        const recordedAt = Date.now();
        session.connect();
        try {
            await post('Profiler.enable');
            await post('Profiler.setSamplingInterval', { interval: 1000 });
            await post('Profiler.start');
            await new Promise(resolve => setTimeout(resolve, durationMs));
            const result = await post('Profiler.stop') as { profile?: CpuProfileData } | undefined;
            await post('Profiler.disable').catch(() => undefined);
            if (result?.profile) {
                const started = performance.now();
                this.lastCpuProfile = attributeCpuProfile(result.profile, this.records.folders(), recordedAt);
                this.overheadMs += performance.now() - started;
            }
        } finally {
            session.disconnect();
        }
    }

    protected connect(): void {
        try {
            const socket = net.createConnection(this.socketPath);
            socket.setEncoding('utf8');
            // Never keeps the plugin host alive.
            socket.unref();
            const decoder = new LineDecoder<HubToHookMessage>();
            socket.on('connect', () => {
                this.socket = socket;
                socket.write(encodeLine({ type: 'hello', token: this.token, pid: process.pid }));
            });
            socket.on('data', (chunk: string) => {
                for (const message of decoder.push(chunk)) {
                    if (message && message.type === 'request') {
                        this.handle(socket, message);
                    }
                }
            });
            socket.on('error', () => {
                // Reported through 'close'.
            });
            socket.on('close', () => {
                const wasConnected = this.socket === socket;
                if (wasConnected) {
                    this.socket = undefined;
                }
                // The backend listens a moment after it forks us: retry a few times; a lost connection after
                // that means the backend is gone (and this process with it).
                if (!wasConnected && ++this.connectAttempts < CONNECT_ATTEMPTS) {
                    setTimeout(() => this.connect(), CONNECT_RETRY_MS).unref();
                }
            });
        } catch {
            // No profiler for this process.
        }
    }

    protected handle(socket: net.Socket, request: HookRequest): void {
        const reply = (response: Omit<HookResponse, 'type' | 'id'>): void => {
            try {
                if (!socket.destroyed) {
                    socket.write(encodeLine({ type: 'response', id: request.id, ...response }));
                }
            } catch {
                // Backend gone.
            }
        };
        const run = async (): Promise<HookSnapshot> => {
            if (request.method === 'cpuProfile') {
                await this.recordCpuProfile(typeof request.seconds === 'number' ? request.seconds : 10);
            }
            return this.snapshot();
        };
        run().then(result => reply({ result }), error => reply({ error: errorMessage(error) }));
    }
}

/** Entry point: called once when the hook is preloaded (`--require`). */
export function installProfilerHook(): void {
    const started = performance.now();
    let profiler: PluginHostProfiler | undefined;
    try {
        // `--require` preloads run in worker threads too: only the plugin host's main thread is profiled.
        if (!isMainThread) {
            return;
        }
        const env = process.env;
        const token = env[PROFILER_TOKEN_ENV];
        const socketPath = env[PROFILER_SOCKET_ENV];
        const hookPath = env[PROFILER_HOOK_ENV];
        // Processes spawned by plugins (language servers, tools) must not load the hook.
        if (hookPath) {
            const rest = withoutRequire(env.NODE_OPTIONS, hookPath);
            if (rest === undefined) {
                delete env.NODE_OPTIONS;
            } else {
                env.NODE_OPTIONS = rest;
            }
        }
        delete env[PROFILER_TOKEN_ENV];
        delete env[PROFILER_SOCKET_ENV];
        delete env[PROFILER_HOOK_ENV];
        if (!token || !socketPath) {
            return;
        }
        profiler = new PluginHostProfiler(token, socketPath);
        profiler.install();
    } catch {
        // Never break the plugin host.
    } finally {
        if (profiler) {
            profiler.addOverhead(performance.now() - started);
        }
    }
}
