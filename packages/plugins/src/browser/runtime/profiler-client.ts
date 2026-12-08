import { inject, injectable } from '@theia/core/shared/inversify';
import type { PluginIdentifiers } from '@theia/plugin-ext/lib/common/plugin-identifiers';
import type { PluginActivationRecord, PluginProfilerSnapshot } from '../../common/profiler-protocol.js';
import { normalizePluginId } from '../../common/runtime/enablement-model.js';
import { PluginProfilerClient } from '../plugins-api.js';
import { HostedPluginSupportProvider, PluginProfilerServerProvider, sleep } from './runtime-services.js';

const ACTIVATE_TIMEOUT_MS = 60_000;
const POLL_MS = 150;

/**
 * Frontend side of the Plugin Profiler: the backend snapshot of this view's plugin host plus the plugins of
 * this view that have no code (themes, grammars), which are active without an activation.
 */
@injectable()
export class ForgePluginProfilerClient implements PluginProfilerClient {

    @inject(PluginProfilerServerProvider) protected readonly server!: PluginProfilerServerProvider;
    @inject(HostedPluginSupportProvider) protected readonly pluginSupport!: HostedPluginSupportProvider;

    async getSnapshot(): Promise<PluginProfilerSnapshot> {
        return this.withDeclarative(await this.server().getSnapshot());
    }

    async recordCpuProfile(seconds: number): Promise<PluginProfilerSnapshot> {
        return this.withDeclarative(await this.server().recordCpuProfile(seconds));
    }

    /**
     * Activates a plugin of this project (like its activation event would) and resolves with its profiler
     * record once the activation finished or failed.
     */
    async activate(pluginId: string, timeoutMs = ACTIVATE_TIMEOUT_MS): Promise<PluginActivationRecord> {
        const id = normalizePluginId(pluginId);
        const support = this.pluginSupport();
        const plugin = support.getPlugin(id as PluginIdentifiers.UnversionedId);
        if (!plugin) {
            throw new Error(`Plugin ${pluginId} is not loaded in this project (not installed, or disabled)`);
        }
        const model = plugin.metadata.model;
        if (!model.entryPoint.backend) {
            return { id, version: model.version, state: 'activated', declarative: true };
        }
        const deadline = Date.now() + timeoutMs;
        let activationDone = false;
        support.activatePlugin(id).then(() => activationDone = true, () => activationDone = true);
        let last: PluginActivationRecord | undefined;
        let doneAt: number | undefined;
        while (Date.now() < deadline) {
            const snapshot = await this.server().getSnapshot();
            last = snapshot.plugins.find(record => record.id === id);
            if (last && (last.state === 'activated' || last.state === 'failed')) {
                return last;
            }
            if (activationDone) {
                doneAt ??= Date.now();
                // Theia finished the activation but the hook saw nothing: the plugin is an ES module (not profiled).
                if (!last && Date.now() - doneAt > 3_000) {
                    throw new Error(`The profiler did not see ${id} load (ES module plugins are not profiled)`);
                }
            }
            await sleep(POLL_MS);
        }
        throw new Error(`Plugin ${id} did not finish activating in ${Math.round(timeoutMs / 1000)} s (state: ${last?.state ?? 'not loaded'})`);
    }

    protected withDeclarative(snapshot: PluginProfilerSnapshot): PluginProfilerSnapshot {
        let plugins: PluginActivationRecord[] = [...snapshot.plugins];
        try {
            const known = new Set(plugins.map(record => record.id));
            const declarative: PluginActivationRecord[] = this.pluginSupport().plugins
                .filter(metadata => !metadata.model.entryPoint.backend && !known.has(metadata.model.id))
                .map(metadata => ({ id: metadata.model.id, version: metadata.model.version, state: 'activated', declarative: true }));
            plugins = [...plugins, ...declarative.sort((a, b) => a.id.localeCompare(b.id))];
        } catch {
            // Plugin support not started (no plugins): the snapshot as is.
        }
        return { ...snapshot, plugins };
    }
}
