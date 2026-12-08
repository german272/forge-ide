import type { HostedPluginSupport } from '@theia/plugin-ext/lib/hosted/browser/hosted-plugin';
import type { PluginEnablementServer } from '../../common/enablement-protocol.js';
import type { PluginProfilerServer } from '../../common/profiler-protocol.js';

/** RPC proxies, created on first use (no connection work at startup unless the plugin host needs it). */
export const PluginEnablementServerProvider = Symbol('PluginEnablementServerProvider');
export type PluginEnablementServerProvider = () => PluginEnablementServer;

export const PluginProfilerServerProvider = Symbol('PluginProfilerServerProvider');
export type PluginProfilerServerProvider = () => PluginProfilerServer;

/** Theia's (rebound) HostedPluginSupport, resolved lazily: it depends on the enablement service itself. */
export const HostedPluginSupportProvider = Symbol('HostedPluginSupportProvider');
export type HostedPluginSupportProvider = () => HostedPluginSupport;

/** The frontend DI container (the lazy profiler view resolves its services from it). */
export const PluginsRuntimeContainer = Symbol('PluginsRuntimeContainer');

/** Command of this package (not part of ForgePluginCommands): reloads this project's view. */
export const RELOAD_PROJECT_COMMAND = 'forge.plugins.reloadProject';

export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** Rejects after `ms` (the RPC proxies never time out on their own). */
export function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
        promise.then(value => {
            clearTimeout(timer);
            resolve(value);
        }, error => {
            clearTimeout(timer);
            reject(error);
        });
    });
}
