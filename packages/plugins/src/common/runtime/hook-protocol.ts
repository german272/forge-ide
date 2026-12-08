/**
 * Wire protocol between the Plugin Profiler hook (in each plugin host process) and the backend
 * (`node/runtime/profiler-hub.ts`): newline-delimited JSON over a Unix socket. No Node or Theia imports:
 * the hook bundles this file.
 */
import type { PluginActivationRecord, PluginCpuProfile } from '../profiler-protocol.js';

/** Unix socket of the backend's profiler hub (set in the plugin host env by the backend). */
export const PROFILER_SOCKET_ENV = 'FORGE_PLUGIN_PROFILER_SOCKET';
/** Per-connection token: tells the hub which frontend connection a plugin host belongs to. */
export const PROFILER_TOKEN_ENV = 'FORGE_PLUGIN_PROFILER_TOKEN';
/** Path of the hook as written into NODE_OPTIONS, so the hook can remove itself from the env it passes on. */
export const PROFILER_HOOK_ENV = 'FORGE_PLUGIN_PROFILER_HOOK';
/** Backend env switch: `FORGE_PLUGIN_PROFILER=0` starts plugin hosts without the hook (overhead A/B, diagnostics). */
export const PROFILER_DISABLE_ENV = 'FORGE_PLUGIN_PROFILER';

export interface HookHello {
    readonly type: 'hello';
    readonly token: string;
    readonly pid: number;
}

export type HookMethod = 'snapshot' | 'cpuProfile';

export interface HookRequest {
    readonly type: 'request';
    readonly id: number;
    readonly method: HookMethod;
    /** cpuProfile: recording length. */
    readonly seconds?: number;
}

/** What the hook knows about its process; the backend adds the process footprint. */
export interface HookSnapshot {
    readonly pid: number;
    /** ms since the plugin host process started. */
    readonly uptimeMs: number;
    /** Epoch ms of the plugin host process start (`performance.timeOrigin`). */
    readonly startedAtEpochMs: number;
    readonly heapUsedMb: number;
    readonly rssMb: number;
    /** Time the hook itself spent in this process (install + bookkeeping around plugin loads), ms. */
    readonly hookOverheadMs: number;
    readonly plugins: readonly PluginActivationRecord[];
    readonly lastCpuProfile?: PluginCpuProfile;
}

export interface HookResponse {
    readonly type: 'response';
    readonly id: number;
    readonly result?: HookSnapshot;
    readonly error?: string;
}

export type HookToHubMessage = HookHello | HookResponse;
export type HubToHookMessage = HookRequest;

/** Splits a stream of newline-delimited JSON into messages; malformed lines are dropped. */
export class LineDecoder<T> {
    protected buffer = '';

    push(chunk: string): T[] {
        this.buffer += chunk;
        const result: T[] = [];
        let newline = this.buffer.indexOf('\n');
        while (newline >= 0) {
            const line = this.buffer.slice(0, newline).trim();
            this.buffer = this.buffer.slice(newline + 1);
            if (line) {
                try {
                    result.push(JSON.parse(line) as T);
                } catch {
                    // Not ours or truncated: ignore.
                }
            }
            newline = this.buffer.indexOf('\n');
        }
        return result;
    }
}

export function encodeLine(message: object): string {
    return `${JSON.stringify(message)}\n`;
}
