import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { MessageService } from '@theia/core/lib/common/message-service';
import { Deferred } from '@theia/core/lib/common/promise-util';
import { WindowService } from '@theia/core/lib/browser/window/window-service';
import type { PluginIdentifiers } from '@theia/plugin-ext/lib/common/plugin-identifiers';
import { forgeProjectIdFromSearch } from '@forge/core';
import { normalizePluginId } from '../../common/runtime/enablement-model.js';
import { PluginProjectEnablement } from '../plugins-api.js';
import { HostedPluginSupportProvider, PluginEnablementServerProvider, withTimeout } from './runtime-services.js';

/** Plugins must not wait for long on a slow backend: past this the project starts with nothing disabled. */
const LOAD_TIMEOUT_MS = 5_000;
const FLUSH_TIMEOUT_MS = 3_000;

/** packages/projects' hook in every project view: flushes the layout / terminals / storage like before hibernation. */
interface ProjectsViewHook {
    flush(): Promise<void>;
}

/**
 * Per-project plugin enablement of this project view (stage 7). The settings are fetched as soon as the
 * plugin support is created; ForgeHostedPluginSupport waits for them before the plugins of this view are
 * synced and drops the disabled ones. A change applies after the project view reloads.
 */
@injectable()
export class ForgePluginProjectEnablement implements PluginProjectEnablement {

    @inject(PluginEnablementServerProvider) protected readonly server!: PluginEnablementServerProvider;
    @inject(HostedPluginSupportProvider) protected readonly pluginSupport!: HostedPluginSupportProvider;
    @inject(MessageService) protected readonly messages!: MessageService;
    @inject(WindowService) protected readonly windowService!: WindowService;

    readonly projectId = forgeProjectIdFromSearch(window.location.search);

    protected disabled = new Set<string>();
    /** Plugins this view dropped because of the project settings (their code is not loaded here). */
    protected readonly rejected = new Set<string>();
    protected readonly readyDeferred = new Deferred<void>();
    protected firstLoad: Promise<void> | undefined;
    protected readonly onDidChangeEmitter = new Emitter<void>();
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    get ready(): Promise<void> {
        return this.readyDeferred.promise;
    }

    @postConstruct()
    protected init(): void {
        if (this.projectId) {
            this.firstLoad = this.refresh();
        } else {
            this.readyDeferred.resolve();
        }
    }

    /** Called by ForgeHostedPluginSupport.beforeSyncPlugins: the first sync uses the load started at construction. */
    async loadForSync(): Promise<void> {
        if (!this.projectId) {
            return;
        }
        const first = this.firstLoad;
        this.firstLoad = undefined;
        await (first ?? this.refresh());
    }

    /** acceptPlugin of ForgeHostedPluginSupport: true when the plugin must not load in this project. */
    rejectsPlugin(pluginId: string): boolean {
        const id = normalizePluginId(pluginId);
        if (this.disabled.has(id)) {
            this.rejected.add(id);
            return true;
        }
        this.rejected.delete(id);
        return false;
    }

    /** The loaded plugin set changed (sync, install, uninstall). */
    pluginsChanged(): void {
        this.onDidChangeEmitter.fire();
    }

    isDisabledForProject(pluginId: string): boolean {
        return this.disabled.has(normalizePluginId(pluginId));
    }

    disabledForProject(): string[] {
        return [...this.disabled].sort();
    }

    async setDisabledForProject(pluginId: string, disabled: boolean): Promise<void> {
        const projectId = this.projectId;
        if (!projectId) {
            throw new Error('Per-project plugin settings need a project view');
        }
        const id = normalizePluginId(pluginId);
        if (!id) {
            throw new Error('No plugin id');
        }
        const settings = await this.server().setDisabledForProject(projectId, id, disabled);
        this.disabled = new Set(settings.disabled);
        this.onDidChangeEmitter.fire();
        this.offerReload(id, disabled);
    }

    get reloadRequired(): boolean {
        const loaded = this.loadedPluginIds();
        for (const id of this.disabled) {
            if (loaded.has(id)) {
                return true;
            }
        }
        for (const id of this.rejected) {
            if (!this.disabled.has(id)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Reloads this project view only (Theia's window reload is routed by packages/projects to the view's
     * webContents; other project tabs keep running). Saves the layout and terminals first, like before
     * hibernation; unsaved editors are confirmed by Theia's own close check.
     */
    async reloadProject(): Promise<void> {
        const hook = (window as unknown as { __forgeProjectsTest?: ProjectsViewHook }).__forgeProjectsTest;
        if (hook) {
            try {
                await withTimeout(hook.flush(), FLUSH_TIMEOUT_MS, 'Saving the project state');
            } catch (error) {
                console.warn('Forge: could not save the project state before the reload', error);
            }
        }
        this.windowService.reload();
    }

    displayName(pluginId: string): string {
        const plugin = this.pluginSupport().getPlugin(normalizePluginId(pluginId) as PluginIdentifiers.UnversionedId);
        return plugin?.metadata.model.displayName || plugin?.metadata.model.name || pluginId;
    }

    loadedPluginIds(): Set<string> {
        try {
            return new Set(this.pluginSupport().plugins.map(plugin => plugin.model.id));
        } catch {
            return new Set();
        }
    }

    protected async refresh(): Promise<void> {
        const projectId = this.projectId;
        if (!projectId) {
            return;
        }
        try {
            const settings = await withTimeout(this.server().getProjectSettings(projectId), LOAD_TIMEOUT_MS, 'Loading the project plugin settings');
            this.disabled = new Set(settings.disabled);
        } catch (error) {
            console.warn('Forge: per-project plugin settings are not available', error);
        } finally {
            this.readyDeferred.resolve();
            this.onDidChangeEmitter.fire();
        }
    }

    protected offerReload(pluginId: string, disabled: boolean): void {
        if (!this.reloadRequired) {
            return;
        }
        const name = this.displayName(pluginId);
        const message = disabled
            ? `"${name}" is disabled for this project. Reload the project to apply.`
            : `"${name}" is enabled for this project. Reload the project to apply.`;
        this.messages.info(message, 'Reload Project').then(action => {
            if (action === 'Reload Project') {
                return this.reloadProject();
            }
            return undefined;
        }).catch(error => console.error('Forge: project reload failed', error));
    }
}
