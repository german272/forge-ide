import { execFile } from 'node:child_process';
import { inject, injectable } from '@theia/core/shared/inversify';
import type { PluginProfilerServer, PluginProfilerSnapshot } from '../../common/profiler-protocol.js';
import { parseProcessFootprintMb } from '../../common/runtime/footprint.js';
import { HookSnapshot } from '../../common/runtime/hook-protocol.js';
import { PluginProfilerConnection } from './profiler-env-contribution.js';
import { PluginProfilerHub } from './profiler-hub.js';

const SNAPSHOT_TIMEOUT_MS = 5_000;
/** A snapshot right after the project view opened may come before its plugin host started. */
const CONNECT_TIMEOUT_MS = 3_000;

/** macOS footprint of one process (what Activity Monitor shows as Memory), MB; undefined when unavailable. */
export function processFootprintMb(pid: number): Promise<number | undefined> {
    if (process.platform !== 'darwin') {
        return Promise.resolve(undefined);
    }
    return new Promise(resolve => {
        execFile('footprint', ['-p', String(pid)], { encoding: 'utf8', timeout: 5_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
            resolve(error ? undefined : parseProcessFootprintMb(stdout));
        });
    });
}

/** Connection-scoped: the profiler of the plugin host that belongs to this frontend connection. */
@injectable()
export class PluginProfilerServerImpl implements PluginProfilerServer {

    @inject(PluginProfilerHub) protected readonly hub!: PluginProfilerHub;
    @inject(PluginProfilerConnection) protected readonly connection!: PluginProfilerConnection;

    async getSnapshot(): Promise<PluginProfilerSnapshot> {
        return this.ask('snapshot', undefined, SNAPSHOT_TIMEOUT_MS);
    }

    async recordCpuProfile(seconds: number): Promise<PluginProfilerSnapshot> {
        const length = Math.min(60, Math.max(1, Number.isFinite(seconds) ? seconds : 10));
        return this.ask('cpuProfile', length, length * 1000 + 15_000);
    }

    protected async ask(method: 'snapshot' | 'cpuProfile', seconds: number | undefined, timeoutMs: number): Promise<PluginProfilerSnapshot> {
        const answer = await this.hub.request(this.connection.token, method, seconds, timeoutMs, CONNECT_TIMEOUT_MS);
        if (!answer) {
            return { available: false, plugins: [] };
        }
        return this.toSnapshot(answer.snapshot, await processFootprintMb(answer.pid));
    }

    protected toSnapshot(hook: HookSnapshot, footprintMb: number | undefined): PluginProfilerSnapshot {
        return {
            available: true,
            hostPid: hook.pid,
            hostUptimeMs: hook.uptimeMs,
            hostStartedAt: hook.startedAtEpochMs,
            hookOverheadMs: hook.hookOverheadMs,
            memory: { processMb: footprintMb ?? hook.rssMb, heapUsedMb: hook.heapUsedMb },
            plugins: hook.plugins,
            lastCpuProfile: hook.lastCpuProfile
        };
    }
}
