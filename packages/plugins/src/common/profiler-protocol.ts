/**
 * Plugin Profiler contract (stage 7). The plugin host of each project view loads our hook
 * (`src/plugin-host/profiler-hook.ts`, bundled to `lib/backend/forge-plugin-profiler-hook.cjs`), which times the
 * `require()` and `activate()` of every plugin and can record a sampling CPU profile; the backend talks to the
 * hook of the plugin host that belongs to the same frontend connection.
 */

export const PLUGIN_PROFILER_PATH = '/services/forge-plugin-profiler';

export type PluginActivationState = 'loaded' | 'activating' | 'activated' | 'failed';

export interface PluginActivationRecord {
    /** Unversioned id `publisher.name` (lower-case as in Theia's model). */
    readonly id: string;
    readonly version?: string;
    readonly state: PluginActivationState;
    /** ms since the plugin host process started, when the main module began to load. */
    readonly startedAt?: number;
    /** `require()` of the plugin's main module (module evaluation), ms. */
    readonly loadMs?: number;
    /** `activate()` call, including the promise it returned, ms. */
    readonly activateMs?: number;
    /** CPU time (user + system) of the plugin host during load + the synchronous part of activate(), ms. */
    readonly activationCpuMs?: number;
    /** JS heap growth across load + activation, MB (approximate: one shared heap). */
    readonly heapDeltaMb?: number;
    /** Error message of a failed load / activation. */
    readonly error?: string;
    /**
     * Added by the frontend: the plugin has no code (themes, grammars, language basics) — its contributions are
     * active without an activation, there is nothing to time.
     */
    readonly declarative?: boolean;
}

export interface PluginCpuShare {
    readonly id: string;
    /** Self time of samples whose script lies in this plugin's folder, ms. */
    readonly selfMs: number;
}

export interface PluginCpuProfile {
    readonly recordedAt: number;
    readonly durationMs: number;
    /** Self time of all samples except idle / GC / program. */
    readonly busyMs: number;
    readonly plugins: readonly PluginCpuShare[];
    /** Busy time outside any plugin (Theia's plugin host API, Node internals). */
    readonly otherMs: number;
}

export interface PluginHostMemory {
    /** Plugin host process footprint (macOS `footprint`) or RSS when footprint is unavailable, MB. */
    readonly processMb: number;
    readonly heapUsedMb: number;
}

export interface PluginProfilerSnapshot {
    /** False when this frontend has no plugin host (no plugins) or the hook is not loaded. */
    readonly available: boolean;
    readonly hostPid?: number;
    readonly hostUptimeMs?: number;
    /** Epoch ms of the plugin host process start: `hostStartedAt + record.startedAt` = epoch of a plugin's load. */
    readonly hostStartedAt?: number;
    /** Time the profiler hook itself spent in the plugin host (install + bookkeeping), ms. */
    readonly hookOverheadMs?: number;
    readonly memory?: PluginHostMemory;
    readonly plugins: readonly PluginActivationRecord[];
    readonly lastCpuProfile?: PluginCpuProfile;
}

export interface PluginProfilerServer {
    getSnapshot(): Promise<PluginProfilerSnapshot>;
    /** Records a sampling CPU profile of the plugin host for `seconds` (1–60) and returns the new snapshot. */
    recordCpuProfile(seconds: number): Promise<PluginProfilerSnapshot>;
}
