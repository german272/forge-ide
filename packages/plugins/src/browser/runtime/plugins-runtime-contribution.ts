import { inject, injectable, interfaces } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { LanguageService } from '@theia/core/lib/browser/language-service';
import { CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import { QuickInputService, QuickPickItem } from '@theia/core/lib/common/quick-pick-service';
import { ForgePluginCommands } from '@forge/core';
import type { PluginActivationRecord, PluginProfilerSnapshot } from '../../common/profiler-protocol.js';
import { ForgePluginProfilerClient } from './profiler-client.js';
import { ForgePluginProjectEnablement } from './project-enablement.js';
import { HostedPluginSupportProvider, PluginsRuntimeContainer, RELOAD_PROJECT_COMMAND } from './runtime-services.js';

/** The lazily loaded profiler view (ui/profiler-ui.ts). */
export interface PluginProfilerUi {
    open(): Promise<void>;
    /** Opens the view and records a CPU profile in it; resolves with the new snapshot. */
    record(seconds: number): Promise<PluginProfilerSnapshot>;
}

/**
 * `window.__forgePluginsRuntimeTest` in every project view (e2e). Commands with arguments go through the
 * Plugins window's `window.__forgePluginsTest.executeCommand`.
 */
export interface ForgePluginsRuntimeTestHook {
    readonly projectId: string | undefined;
    /** Plugin ids loaded in this view (accepted by the plugin support). */
    loadedPlugins(): string[];
    /** Language ids registered in this view. */
    languages(): string[];
}

interface PluginPickItem extends QuickPickItem {
    readonly pluginId: string;
}

/**
 * Startup part of the plugins runtime: commands (per-project enable / disable, reload, Plugin Profiler,
 * snapshot and activate for tests) and the e2e hook. The profiler view is a lazy chunk.
 */
@injectable()
export class PluginsRuntimeContribution implements CommandContribution, FrontendApplicationContribution {

    @inject(PluginsRuntimeContainer) protected readonly container!: interfaces.Container;
    @inject(ForgePluginProjectEnablement) protected readonly enablement!: ForgePluginProjectEnablement;
    @inject(ForgePluginProfilerClient) protected readonly profiler!: ForgePluginProfilerClient;
    @inject(HostedPluginSupportProvider) protected readonly pluginSupport!: HostedPluginSupportProvider;
    @inject(QuickInputService) protected readonly quickInput!: QuickInputService;
    @inject(MessageService) protected readonly messages!: MessageService;

    protected ui: Promise<PluginProfilerUi> | undefined;

    initialize(): void {
        const hook: ForgePluginsRuntimeTestHook = {
            projectId: this.enablement.projectId,
            loadedPlugins: () => [...this.enablement.loadedPluginIds()].sort(),
            languages: () => this.container.get(LanguageService).languages.map(language => language.id).sort()
        };
        (window as unknown as { __forgePluginsRuntimeTest?: ForgePluginsRuntimeTestHook }).__forgePluginsRuntimeTest = hook;
    }

    registerCommands(registry: CommandRegistry): void {
        const inProject = () => this.enablement.projectId !== undefined;
        registry.registerCommand({ id: ForgePluginCommands.DISABLE_FOR_PROJECT, label: 'Disable Plugin for This Project…' }, {
            execute: (arg?: unknown) => this.setForProject(arg, true),
            isEnabled: inProject,
            isVisible: inProject
        });
        registry.registerCommand({ id: ForgePluginCommands.ENABLE_FOR_PROJECT, label: 'Enable Plugin for This Project…' }, {
            execute: (arg?: unknown) => this.setForProject(arg, false),
            isEnabled: inProject,
            isVisible: inProject
        });
        registry.registerCommand({ id: RELOAD_PROJECT_COMMAND, label: 'Reload Project' }, {
            execute: () => this.enablement.reloadProject()
        });
        registry.registerCommand({ id: ForgePluginCommands.OPEN_PROFILER, label: 'Plugin Profiler' }, {
            execute: async () => (await this.loadUi()).open()
        });
        registry.registerCommand({ id: ForgePluginCommands.RECORD_CPU_PROFILE, category: 'Plugin Profiler', label: 'Record CPU Profile (10 s)' }, {
            execute: async (seconds?: unknown) => (await this.loadUi()).record(typeof seconds === 'number' && seconds > 0 ? seconds : 10)
        });
        registry.registerCommand({ id: ForgePluginCommands.PROFILER_SNAPSHOT }, {
            execute: (): Promise<PluginProfilerSnapshot> => this.profiler.getSnapshot()
        });
        registry.registerCommand({ id: ForgePluginCommands.ACTIVATE }, {
            execute: (id?: unknown, timeoutMs?: unknown): Promise<PluginActivationRecord> => {
                if (typeof id !== 'string' || !id) {
                    return Promise.reject(new Error(`${ForgePluginCommands.ACTIVATE}: pass a plugin id`));
                }
                return this.profiler.activate(id, typeof timeoutMs === 'number' ? timeoutMs : undefined);
            }
        });
    }

    protected async setForProject(arg: unknown, disabled: boolean): Promise<void> {
        const id = typeof arg === 'string' && arg ? arg : (await this.pickPlugin(disabled))?.pluginId;
        if (!id) {
            return;
        }
        try {
            await this.enablement.setDisabledForProject(id, disabled);
        } catch (error) {
            this.messages.error(`Could not ${disabled ? 'disable' : 'enable'} ${id} for this project: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /** Disable: the plugins enabled in this project; enable: the ones disabled for it. */
    protected async pickPlugin(forDisable: boolean): Promise<PluginPickItem | undefined> {
        let items: PluginPickItem[];
        if (forDisable) {
            items = this.pluginSupport().plugins
                .filter(plugin => !this.enablement.isDisabledForProject(plugin.model.id))
                .map(plugin => ({ label: plugin.model.displayName || plugin.model.name, description: plugin.model.id, pluginId: plugin.model.id }));
        } else {
            items = this.enablement.disabledForProject()
                .map(id => ({ label: this.enablement.displayName(id), description: id, pluginId: id }));
        }
        items.sort((a, b) => a.label.localeCompare(b.label));
        if (items.length === 0) {
            this.messages.info(forDisable ? 'No plugins are enabled in this project.' : 'No plugins are disabled for this project.');
            return undefined;
        }
        return this.quickInput.showQuickPick(items, {
            placeholder: forDisable ? 'Plugin to disable for this project' : 'Plugin to enable for this project',
            matchOnDescription: true
        });
    }

    protected loadUi(): Promise<PluginProfilerUi> {
        if (!this.ui) {
            const loading = import('./ui/profiler-ui.js').then(module => module.createPluginProfilerUi(this.container));
            loading.catch(error => {
                console.error('Forge: could not load the Plugin Profiler view', error);
                this.ui = undefined;
            });
            this.ui = loading;
        }
        return this.ui;
    }
}
