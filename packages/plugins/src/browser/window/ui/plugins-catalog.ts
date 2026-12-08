import markdownit from '@theia/core/shared/markdown-it';
import * as DOMPurify from '@theia/core/shared/dompurify';
import { DEFAULT_SUPPORTED_API_VERSION } from '@theia/core/shared/@theia/application-package/lib/api';
import { Endpoint } from '@theia/core/lib/browser/endpoint';
import URI from '@theia/core/lib/common/uri';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { PluginIdentifiers, PluginModel, PluginType } from '@theia/plugin-ext/lib/common/plugin-protocol';
import type { VSXExtensionRaw, VSXSearchEntry, VSXTargetPlatform } from '@theia/ovsx-client/lib/ovsx-types';
import { checkEngine, comparePluginVersions, EngineCheck, pickRegistryVersion } from '../../../common/window/engine-compat.js';
import type { InstalledPluginInfo } from '../../../common/window/plugin-list.js';
import { readProjectRecommendations } from '../plugins-recommendations.js';
import type { PluginsServices } from './plugins-services.js';

/** An installed plugin (built-in or user-installed) as the window shows it. */
export interface InstalledPlugin extends InstalledPluginInfo {
    readonly versionedId: PluginIdentifiers.VersionedId;
    readonly iconUrl?: string;
    /** Absolute path of the plugin's README on disk. */
    readonly readmePath?: string;
    /** `engines.vscode` */
    readonly engine?: string;
    readonly compatibility: EngineCheck;
    /** Synced into this project view (its contributions are registered, its code runs in this plugin host). */
    readonly loaded: boolean;
}

/** A plugin of the Open VSX registry (search result, recommendation, open alternative). */
export interface RegistryPlugin {
    readonly id: string;
    readonly displayName: string;
    readonly description: string;
    readonly publisher: string;
    /** The version to install: the newest compatible one, else the newest one (then `compatible` is false). */
    readonly version: string;
    readonly compatible: boolean;
    readonly requiredApi?: string;
    readonly iconUrl?: string;
    readonly readmeUrl?: string;
    readonly downloadCount?: number;
}

const SEARCH_SIZE = 50;

interface CachedModel {
    readonly model: PluginModel;
    readonly builtin: boolean;
}

/**
 * Data of the Plugins window: installed plugins (Theia's `HostedPluginServer` + this view's
 * `HostedPluginSupport`), the project's recommendations, Open VSX search and details (`VSXRegistryService`,
 * Theia's backend client of Open VSX). Refreshes itself when plugins are deployed or the enablement changes.
 */
export class PluginsCatalog implements Disposable {

    protected readonly onDidChangeEmitter = new Emitter<void>();
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;
    protected readonly toDispose = new DisposableCollection(this.onDidChangeEmitter);

    installed = new Map<string, InstalledPlugin>();
    recommendedIds: string[] = [];
    supportedApi: string = DEFAULT_SUPPORTED_API_VERSION;
    readonly ready: Promise<void>;

    /** Metadata of plugins this view did not load (disabled, other version): immutable per versioned id. */
    protected readonly models = new Map<string, CachedModel>();
    protected readonly registryDetails = new Map<string, Promise<RegistryPlugin | undefined>>();
    protected readonly readmes = new Map<string, Promise<string>>();
    protected refreshing: Promise<void> | undefined;
    protected refreshAgain = false;
    protected refreshTimer: ReturnType<typeof setTimeout> | undefined;
    protected platform: Promise<VSXTargetPlatform | undefined> | undefined;

    constructor(protected readonly services: PluginsServices) {
        const schedule = (): void => this.scheduleRefresh();
        this.toDispose.push(services.watcher.onDidDeploy(schedule));
        this.toDispose.push(services.support.onDidChangePlugins(schedule));
        if (services.enablement) {
            this.toDispose.push(services.enablement.onDidChange(schedule));
        }
        this.toDispose.push(Disposable.create(() => clearTimeout(this.refreshTimer)));
        this.ready = this.init();
    }

    dispose(): void {
        this.toDispose.dispose();
    }

    protected async init(): Promise<void> {
        try {
            this.supportedApi = await this.services.vsxEnvironment?.getVscodeApiVersion() ?? DEFAULT_SUPPORTED_API_VERSION;
        } catch {
            // Theia's default.
        }
        await this.refresh();
        this.loadRecommendations();
    }

    get registryAvailable(): boolean {
        return !!this.services.registry;
    }

    /** True when the plugins running in this view differ from the settings (Theia's `outOfSync`, project reload). */
    get needsReload(): boolean {
        return this.services.support.plugins.some(plugin => plugin.outOfSync) || !!this.services.enablement?.reloadRequired;
    }

    get perProject(): boolean {
        return !!this.services.enablement?.projectId;
    }

    scheduleRefresh(): void {
        clearTimeout(this.refreshTimer);
        this.refreshTimer = setTimeout(() => this.refresh(), 100);
    }

    /** Re-reads the installed plugins; concurrent calls coalesce into one more pass. */
    refresh(): Promise<void> {
        if (this.refreshing) {
            this.refreshAgain = true;
            return this.refreshing;
        }
        const run = async (): Promise<void> => {
            do {
                this.refreshAgain = false;
                try {
                    await this.doRefresh();
                } catch (error) {
                    console.warn('Forge Plugins: could not read the installed plugins', error);
                }
            } while (this.refreshAgain);
        };
        this.refreshing = run().finally(() => {
            this.refreshing = undefined;
        });
        return this.refreshing;
    }

    protected async doRefresh(): Promise<void> {
        const { hostedServer, pluginServer, support, enablement } = this.services;
        // A plugin uninstalled in this session stays in the session's installed ids (and keeps running) until reload.
        const [sessionIds, disabledIds, uninstalledIds] = await Promise.all([
            hostedServer.getInstalledPluginIds(), hostedServer.getDisabledPluginIds(), pluginServer.getUninstalledPlugins()
        ]);
        const uninstalled = new Set<string>(uninstalledIds);
        const installedIds = sessionIds.filter(versionedId => !uninstalled.has(versionedId));
        if (enablement) {
            await enablement.ready.catch(() => undefined);
        }
        const disabled = new Set<string>(disabledIds);
        const missing: PluginIdentifiers.VersionedId[] = [];
        for (const versionedId of installedIds) {
            const loaded = support.getPlugin(PluginIdentifiers.unversionedFromVersioned(versionedId));
            if (loaded && PluginIdentifiers.componentsToVersionedId(loaded.metadata.model) === versionedId) {
                this.models.set(versionedId, { model: loaded.metadata.model, builtin: loaded.type === PluginType.System });
            } else if (!this.models.has(versionedId)) {
                missing.push(versionedId);
            }
        }
        if (missing.length > 0) {
            for (const plugin of await hostedServer.getDeployedPlugins(missing)) {
                const model = plugin.metadata.model;
                this.models.set(PluginIdentifiers.componentsToVersionedId(model), { model, builtin: plugin.type === PluginType.System });
            }
        }
        const installed = new Map<string, InstalledPlugin>();
        for (const versionedId of installedIds) {
            const cached = this.models.get(versionedId);
            if (!cached) {
                continue;
            }
            const { model, builtin } = cached;
            const id = PluginIdentifiers.componentsToUnversionedId(model);
            const loaded = support.getPlugin(id);
            const engine = model.engine?.type === 'vscode' ? model.engine.version : undefined;
            const plugin: InstalledPlugin = {
                id,
                versionedId,
                version: model.version,
                displayName: model.displayName || model.name,
                description: model.description ?? '',
                publisher: model.publisher,
                builtin,
                disabledGlobally: disabled.has(id),
                disabledForProject: !!enablement?.isDisabledForProject(id),
                ...(model.iconUrl ? { iconUrl: restUrl(model.iconUrl) } : {}),
                ...(model.readmeUrl && model.packagePath ? { readmePath: readmePath(model.packagePath, model.readmeUrl) } : {}),
                ...(engine ? { engine } : {}),
                compatibility: checkEngine(engine, this.supportedApi),
                loaded: !!loaded && loaded.metadata.model.version === model.version
            };
            // Several versions of one plugin: the deployer runs the newest, show that one.
            const previous = installed.get(id);
            if (!previous || plugin.loaded || (!previous.loaded && comparePluginVersions(plugin.version, previous.version) > 0)) {
                installed.set(id, plugin);
            }
        }
        this.installed = installed;
        this.onDidChangeEmitter.fire();
    }

    /** `.vscode/extensions.json` of the project (read when the window opens). */
    async loadRecommendations(): Promise<void> {
        try {
            this.recommendedIds = await readProjectRecommendations(this.services.workspace, this.services.files);
            this.onDidChangeEmitter.fire();
        } catch (error) {
            console.warn('Forge Plugins: could not read the recommendations', error);
        }
    }

    protected targetPlatform(): Promise<VSXTargetPlatform | undefined> {
        if (!this.platform) {
            this.platform = this.services.appServer.getApplicationPlatform()
                .then(platform => platform as VSXTargetPlatform, () => undefined);
        }
        return this.platform;
    }

    /** Open VSX search (Theia's `VSXRegistryService`); the empty query lists the most downloaded plugins. */
    async search(text: string): Promise<RegistryPlugin[]> {
        const registry = this.services.registry;
        if (!registry) {
            throw new Error('Open VSX is not available in this build');
        }
        const result = await registry.search({
            query: text,
            size: SEARCH_SIZE,
            includeAllVersions: true,
            sortBy: text ? 'relevance' : 'downloadCount',
            sortOrder: 'desc'
        });
        const plugins: RegistryPlugin[] = [];
        for (const entry of result.extensions) {
            const plugin = this.fromSearchEntry(entry);
            if (plugin) {
                plugins.push(plugin);
            }
        }
        return plugins;
    }

    protected fromSearchEntry(entry: VSXSearchEntry): RegistryPlugin | undefined {
        const versions = entry.allVersions && entry.allVersions.length > 0 ? entry.allVersions : [entry];
        const picked = pickRegistryVersion(entry.namespace, versions, this.supportedApi);
        if (!picked) {
            return undefined;
        }
        return {
            id: `${entry.namespace}.${entry.name}`.toLowerCase(),
            displayName: entry.displayName || entry.name,
            description: entry.description ?? '',
            publisher: entry.namespace,
            version: picked.version,
            compatible: picked.compatible,
            ...(picked.required ? { requiredApi: picked.required } : {}),
            ...(entry.files.icon ? { iconUrl: entry.files.icon } : {}),
            ...(entry.files.readme ? { readmeUrl: entry.files.readme } : {}),
            downloadCount: entry.downloadCount
        };
    }

    /** Details of a plugin from Open VSX (recommendations, alternatives, update check); cached. */
    resolveRegistryPlugin(id: string): Promise<RegistryPlugin | undefined> {
        let pending = this.registryDetails.get(id);
        if (!pending) {
            pending = this.doResolveRegistryPlugin(id);
            pending.catch(() => this.registryDetails.delete(id));
            this.registryDetails.set(id, pending);
        }
        return pending;
    }

    protected async doResolveRegistryPlugin(id: string): Promise<RegistryPlugin | undefined> {
        const registry = this.services.registry;
        if (!registry) {
            return undefined;
        }
        const targetPlatform = await this.targetPlatform();
        let raw: VSXExtensionRaw | undefined = await registry.findLatestCompatibleExtension({
            extensionId: id, includeAllVersions: true, ...(targetPlatform ? { targetPlatform } : {})
        });
        let compatible = true;
        if (!raw || raw.error) {
            // No compatible version: offer the newest one with «Install Anyway».
            raw = (await registry.query({ extensionId: id })).extensions?.[0];
            compatible = false;
        }
        if (!raw || raw.error) {
            return undefined;
        }
        const check = checkEngine(raw.engines?.vscode, this.supportedApi);
        return {
            id: `${raw.namespace}.${raw.name}`.toLowerCase(),
            displayName: raw.displayName || raw.name,
            description: raw.description ?? '',
            publisher: raw.namespace,
            version: raw.version,
            compatible: compatible && check.compatible,
            ...(check.required && !check.compatible ? { requiredApi: check.required } : {}),
            ...(raw.files.icon ? { iconUrl: raw.files.icon } : {}),
            ...(raw.files.readme ? { readmeUrl: raw.files.readme } : {}),
            downloadCount: raw.downloadCount
        };
    }

    /** README as sanitized HTML (lazy: only for the plugin shown in the details pane); empty when there is none. */
    readme(key: string, source: { readonly local?: string; readonly remote?: string }): Promise<string> {
        let pending = this.readmes.get(key);
        if (!pending) {
            pending = this.fetchReadme(source).then(markdown => markdown ? DOMPurify.sanitize(markdownit({ html: true }).render(markdown)) : '');
            pending.catch(() => this.readmes.delete(key));
            this.readmes.set(key, pending);
        }
        return pending;
    }

    protected async fetchReadme(source: { readonly local?: string; readonly remote?: string }): Promise<string | undefined> {
        if (source.local) {
            // A file of the deployed plugin (the backend's REST URL of it is refused by Electron's request proxy).
            return (await this.services.files.read(URI.fromFilePath(source.local))).value;
        }
        if (source.remote && this.services.registry) {
            return this.services.registry.fetchReadme(source.remote);
        }
        return undefined;
    }
}

/** `<packagePath>/<README file name>`: Theia's readmeUrl ends with the file name. */
function readmePath(packagePath: string, readmeUrl: string): string {
    const name = decodeURIComponent(readmeUrl.slice(readmeUrl.lastIndexOf('/') + 1));
    return `${packagePath.replace(/\/+$/, '')}/${name}`;
}

function restUrl(path: string): string {
    return new Endpoint({ path }).getRestUrl().toString();
}
