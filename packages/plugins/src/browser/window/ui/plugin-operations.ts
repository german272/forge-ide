import { ConfirmDialog } from '@theia/core/lib/browser/dialogs';
import { Event } from '@theia/core/lib/common/event';
import { Emitter } from '@theia/core/lib/common/event';
import { QuickPickItem } from '@theia/core/lib/common/quick-pick-service';
import { PluginIdentifiers } from '@theia/plugin-ext/lib/common/plugin-protocol';
import { VSCodeExtensionUri } from '@theia/plugin-ext-vscode/lib/common/plugin-vscode-uri';
import { checkEngine } from '../../../common/window/engine-compat.js';
import { InstallVsixRequest, InstallVsixResult, NotLoadedReason, VsixManifest } from '../../../common/window/plugins-window-protocol.js';
import { errorMessage } from './dom.js';
import type { InstalledPlugin, PluginsCatalog, RegistryPlugin } from './plugins-catalog.js';
import type { PluginsServices } from './plugins-services.js';

/** How long an install waits for the plugin to show up in this project view. */
const LOAD_TIMEOUT_MS = 120_000;

export interface LoadState {
    readonly loaded: boolean;
    readonly reason?: NotLoadedReason;
}

/** `HostedPluginSupport` keeps its plugin-load chain protected; we only read it to wait for a load pass to end. */
interface LoadQueueAccess {
    readonly loadQueue?: Promise<void>;
}

/**
 * Plugin operations of the Plugins window and its commands: install (Open VSX, `.vsix`), update, uninstall,
 * enable / disable globally (Theia's `PluginServer`) and for the project (`PluginProjectEnablement`).
 * Installs run one at a time.
 */
export class PluginOperations {

    protected queue: Promise<unknown> = Promise.resolve();
    protected readonly busy = new Set<string>();
    protected readonly onDidChangeBusyEmitter = new Emitter<void>();
    readonly onDidChangeBusy: Event<void> = this.onDidChangeBusyEmitter.event;

    constructor(protected readonly services: PluginsServices, protected readonly catalog: PluginsCatalog) { }

    isBusy(id: string): boolean {
        return this.busy.has(id);
    }

    protected run<T>(id: string, task: () => Promise<T>): Promise<T> {
        const result = this.queue.then(async () => {
            this.busy.add(id);
            this.onDidChangeBusyEmitter.fire();
            try {
                return await task();
            } finally {
                this.busy.delete(id);
                this.onDidChangeBusyEmitter.fire();
            }
        });
        this.queue = result.catch(() => undefined);
        return result;
    }

    /** «Install Anyway» for a plugin that needs a newer VS Code API. */
    protected async confirmIncompatible(name: string, required: string | undefined): Promise<boolean> {
        const dialog = new ConfirmDialog({
            title: 'Plugin May Not Work',
            msg: `${name} requires VS Code API ${required ?? 'newer than supported'}, Forge supports ${this.catalog.supportedApi}. ` +
                'It may fail to activate or some of its features may not work.',
            ok: 'Install Anyway',
            cancel: 'Cancel'
        });
        dialog.addClass('forge-plugins-compat-dialog');
        return !!await dialog.open();
    }

    /**
     * Installs a `.vsix` (`forge.plugins.installVsix`). The returned promise resolves after
     *  1. the backend deployed the plugin (`PluginServer.install('local-file:<path>')` resolved). An identical
     *     version that is already installed is replaced in place (status `reinstalled`, see VsixReinstallResolver):
     *     its files are new at once, code already running in a plugin host keeps running until a project reload, and
     *  2. this project's frontend synced it: `HostedPluginSupport.getPlugin(id)` returns this version and the
     *     plugin-load pass that picked it up has finished, i.e. its contributions (commands, languages, views) are
     *     registered and the plugin was handed to this project's plugin host, so activation events and
     *     `forge.plugins.activate` work (`loaded: true`).
     * When the plugin cannot run in this view the promise still resolves, with `loaded: false` and the reason:
     * disabled globally or for the project, another version already running (reload required), or a 120 s timeout.
     * It rejects when the file is not a VS Code extension or the deployment fails. An incompatible `engines.vscode`
     * asks «Install Anyway» for interactive requests (file dialog, drop); a path argument only warns.
     */
    async installVsix(request: InstallVsixRequest | undefined): Promise<InstallVsixResult | undefined> {
        const path = request?.path ?? await this.pickVsix();
        if (!path) {
            return undefined;
        }
        const interactive = request ? request.interactive : true;
        let manifest: VsixManifest;
        try {
            manifest = await this.services.windowServer.readVsixManifest(path);
        } catch (error) {
            this.services.messages.error(`Could not install ${path}: ${errorMessage(error)}`);
            throw error;
        }
        const name = manifest.displayName ?? manifest.id;
        const check = checkEngine(manifest.engine, this.catalog.supportedApi);
        const base = { id: manifest.id, version: manifest.version, compatible: check.compatible };
        if (!check.compatible) {
            if (interactive) {
                if (!await this.confirmIncompatible(name, check.required)) {
                    return { ...base, status: 'cancelled', loaded: false };
                }
            } else {
                this.services.messages.warn(`${name} requires VS Code API ${check.required}, Forge supports ${check.supported}: it may not work.`);
            }
        }
        return this.run(manifest.id, async () => {
            const versionedId = PluginIdentifiers.componentsToVersionedId(manifest);
            const [sessionIds, uninstalledIds] = await Promise.all([
                this.services.hostedServer.getInstalledPluginIds(), this.services.pluginServer.getUninstalledPlugins()
            ]);
            const reinstall = sessionIds.includes(versionedId) && !uninstalledIds.includes(versionedId);
            try {
                await this.services.progress.withProgress(`Installing ${name} ${manifest.version}…`, 'notification',
                    () => this.services.pluginServer.install(`local-file:${path}`));
            } catch (error) {
                this.services.messages.error(`Could not install ${name}: ${errorMessage(error)}`);
                throw error;
            }
            const state = await this.waitUntilLoaded(manifest.id, manifest.version);
            this.catalog.scheduleRefresh();
            this.reportInstalled(name, state);
            return { ...base, status: reinstall ? 'reinstalled' : 'installed', ...loadFields(state) };
        });
    }

    protected async pickVsix(): Promise<string | undefined> {
        const uri = await this.services.fileDialog.showOpenDialog({
            title: 'Install Plugin from VSIX',
            openLabel: 'Install',
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            filters: { 'VS Code Extension (*.vsix)': ['vsix'] }
        });
        return uri?.path.fsPath();
    }

    /** Install from Open VSX (Marketplace, Recommended, an open alternative) or update to `plugin.version`. */
    async installFromRegistry(plugin: RegistryPlugin): Promise<LoadState | undefined> {
        if (!plugin.compatible && !await this.confirmIncompatible(plugin.displayName, plugin.requiredApi)) {
            return undefined;
        }
        return this.run(plugin.id, async () => {
            const label = `${plugin.displayName} ${plugin.version}`;
            try {
                await this.services.progress.withProgress(`Installing ${label}…`, 'notification',
                    () => this.services.pluginServer.install(VSCodeExtensionUri.fromId(plugin.id, plugin.version).toString()));
            } catch (error) {
                this.services.messages.error(`Could not install ${label}: ${errorMessage(error)}`);
                return { loaded: false };
            }
            const state = await this.waitUntilLoaded(plugin.id, plugin.version);
            this.catalog.scheduleRefresh();
            this.reportInstalled(plugin.displayName, state);
            return state;
        });
    }

    protected reportInstalled(name: string, state: LoadState): void {
        if (state.reason === 'reloadRequired') {
            this.offerReload(`${name} is installed. Reload the project to use the new version.`);
        } else if (state.reason === 'disabledForProject') {
            this.services.messages.info(`${name} is installed but disabled for this project.`);
        } else if (state.reason === 'disabledGlobally') {
            this.services.messages.info(`${name} is installed but disabled.`);
        }
    }

    async uninstall(id: string | undefined): Promise<void> {
        const plugin = await this.pick(id, candidate => !candidate.builtin, 'Select a plugin to uninstall');
        if (!plugin) {
            return;
        }
        if (plugin.builtin) {
            this.services.messages.warn(`${plugin.displayName} is built in: disable it instead.`);
            return;
        }
        await this.run(plugin.id, async () => {
            await this.services.progress.withProgress(`Uninstalling ${plugin.displayName}…`, 'notification',
                () => this.services.pluginServer.uninstall(plugin.versionedId));
            await this.catalog.refresh();
        });
        if (plugin.loaded) {
            this.offerReload(`${plugin.displayName} is uninstalled. Reload the project to unload it.`);
        }
    }

    async setEnabledGlobally(id: string | undefined, enabled: boolean): Promise<void> {
        const plugin = await this.pick(id, candidate => candidate.disabledGlobally === enabled,
            enabled ? 'Select a plugin to enable' : 'Select a plugin to disable');
        if (!plugin) {
            return;
        }
        await this.run(plugin.id, async () => {
            const { pluginServer } = this.services;
            const pluginId = plugin.id as PluginIdentifiers.UnversionedId;
            await (enabled ? pluginServer.enablePlugin(pluginId) : pluginServer.disablePlugin(pluginId));
            await this.catalog.refresh();
        });
        if (!enabled && plugin.loaded) {
            this.offerReload(`${plugin.displayName} is disabled. Reload the project to unload it.`);
        }
    }

    async setEnabledForProject(id: string, enabled: boolean): Promise<void> {
        const enablement = this.services.enablement;
        if (!enablement?.projectId) {
            this.services.messages.warn('Per-project plugin settings need a project window.');
            return;
        }
        await this.run(id, async () => {
            await enablement.setDisabledForProject(id, !enabled);
            await this.catalog.refresh();
        });
    }

    async reloadProject(): Promise<void> {
        const enablement = this.services.enablement;
        if (enablement) {
            await enablement.reloadProject();
        } else {
            this.services.windowService.reload();
        }
    }

    protected offerReload(message: string): void {
        const reload = 'Reload Project';
        this.services.messages.info(message, reload).then(choice => {
            if (choice === reload) {
                this.reloadProject();
            }
        });
    }

    /** The installed plugin with this id, or a quick pick among those matching `filter`. */
    protected async pick(id: string | undefined, filter: (plugin: InstalledPlugin) => boolean, placeholder: string): Promise<InstalledPlugin | undefined> {
        await this.catalog.ready;
        if (id) {
            const plugin = this.catalog.installed.get(id.toLowerCase());
            if (!plugin) {
                this.services.messages.warn(`Plugin ${id} is not installed.`);
            }
            return plugin;
        }
        const items: (QuickPickItem & { plugin: InstalledPlugin })[] = [...this.catalog.installed.values()]
            .filter(filter)
            .sort((a, b) => a.displayName.localeCompare(b.displayName))
            .map(plugin => ({ label: plugin.displayName, description: plugin.id, detail: plugin.description, plugin }));
        const picked = await this.services.quickInput.showQuickPick(items, { placeholder, matchOnDescription: true });
        return picked?.plugin;
    }

    /**
     * Waits until `id@version` runs in this project view: synced by `HostedPluginSupport` and the load pass that
     * synced it finished (contributions registered, plugin started in this project's plugin host).
     */
    async waitUntilLoaded(id: string, version: string, timeout = LOAD_TIMEOUT_MS): Promise<LoadState> {
        const { support, hostedServer, enablement } = this.services;
        const unversioned = id.toLowerCase() as PluginIdentifiers.UnversionedId;
        if ((await hostedServer.getDisabledPluginIds()).includes(unversioned)) {
            return { loaded: false, reason: 'disabledGlobally' };
        }
        if (enablement) {
            await enablement.ready.catch(() => undefined);
            if (enablement.isDisabledForProject(unversioned)) {
                return { loaded: false, reason: 'disabledForProject' };
            }
        }
        const deadline = Date.now() + timeout;
        let kicked = false;
        for (;;) {
            const plugin = support.getPlugin(unversioned);
            if (plugin) {
                if (plugin.metadata.model.version !== version) {
                    return { loaded: false, reason: 'reloadRequired' };
                }
                break;
            }
            const left = deadline - Date.now();
            if (left <= 0) {
                return { loaded: false, reason: 'timeout' };
            }
            if (!kicked && timeout - left > 5_000) {
                // The deploy notification normally triggers the load; make sure a pass runs.
                kicked = true;
                support.load();
            }
            await waitForEvent(support.onDidChangePlugins, Math.min(left, 250));
        }
        await this.loadPassFinished();
        return { loaded: true };
    }

    protected async loadPassFinished(): Promise<void> {
        const access = this.services.support as unknown as LoadQueueAccess;
        for (let pass = 0; pass < 10; pass++) {
            const queue = access.loadQueue;
            if (!queue) {
                await this.services.support.didStart;
                return;
            }
            await queue;
            if (access.loadQueue === queue) {
                return;
            }
        }
    }
}

function loadFields(state: LoadState): { loaded: boolean; notLoadedReason?: NotLoadedReason } {
    return { loaded: state.loaded, ...(state.reason ? { notLoadedReason: state.reason } : {}) };
}

function waitForEvent(event: Event<void>, timeout: number): Promise<void> {
    return new Promise(resolve => {
        const timer = setTimeout(done, timeout);
        const listener = event(done);
        function done(): void {
            clearTimeout(timer);
            listener.dispose();
            resolve();
        }
    });
}
