import { Event } from '@theia/core/lib/common/event';
import { PluginProfilerSnapshot } from '../common/profiler-protocol.js';

/**
 * Frontend services shared by the two halves of @forge/plugins:
 * - `runtime/` binds them (per-project enablement, profiler client);
 * - `window/` (the Plugins window) uses them for "Disable for This Project" and the activation-time column.
 */
export const PluginProjectEnablement = Symbol('PluginProjectEnablement');
export interface PluginProjectEnablement {
    /** Project of this view (`?forgeProject=`); undefined in a standalone window: per-project actions are hidden. */
    readonly projectId: string | undefined;
    /** Resolves once the project's settings are loaded. */
    readonly ready: Promise<void>;
    isDisabledForProject(pluginId: string): boolean;
    /** Persists the change and offers to reload the project view; resolves after it is stored. */
    setDisabledForProject(pluginId: string, disabled: boolean): Promise<void>;
    /** True when a change waits for a project reload (the loaded plugin set differs from the settings). */
    readonly reloadRequired: boolean;
    reloadProject(): Promise<void>;
    readonly onDidChange: Event<void>;
}

export const PluginProfilerClient = Symbol('PluginProfilerClient');
export interface PluginProfilerClient {
    getSnapshot(): Promise<PluginProfilerSnapshot>;
    recordCpuProfile(seconds: number): Promise<PluginProfilerSnapshot>;
}
