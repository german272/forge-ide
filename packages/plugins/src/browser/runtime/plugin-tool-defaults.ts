import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { PreferenceSchemaService } from '@theia/core/lib/common/preferences/preference-schema';
import { pendingToolDefaults, PluginToolPaths, PluginToolPathsServer } from '../../common/runtime/plugin-tool-defaults.js';
import { withTimeout } from './runtime-services.js';

export const PluginToolPathsServerProvider = Symbol('PluginToolPathsServerProvider');
export type PluginToolPathsServerProvider = () => PluginToolPathsServer;

const LOAD_TIMEOUT_MS = 5_000;

/**
 * Registers default values for settings of plugins that look for tools bundled with VS Code (see
 * common/runtime/plugin-tool-defaults.ts), once a plugin declares the setting. Defaults only: user and workspace
 * settings win. The tool paths are fetched at construction; ForgeHostedPluginSupport waits for them before the
 * plugins' contributions (and so their settings) load, so the default is in place before any plugin activates.
 */
@injectable()
export class PluginToolDefaults {

    @inject(PreferenceSchemaService) protected readonly schema!: PreferenceSchemaService;
    @inject(PluginToolPathsServerProvider) protected readonly server!: PluginToolPathsServerProvider;

    protected paths: PluginToolPaths = {};
    protected readonly applied = new Set<string>();
    protected loading: Promise<void> | undefined;

    @postConstruct()
    protected init(): void {
        this.schema.onDidChangeSchema(() => this.apply());
    }

    /** Fetches the tool paths once (later calls return the same promise). */
    ready(): Promise<void> {
        if (!this.loading) {
            this.loading = withTimeout(this.server().getToolPaths(), LOAD_TIMEOUT_MS, 'Loading the plugin tool paths')
                .then(paths => {
                    this.paths = paths;
                    this.apply();
                }, error => console.warn('Forge: tool defaults for plugins are not available', error));
        }
        return this.loading;
    }

    protected apply(): void {
        for (const [key, value] of pendingToolDefaults(this.paths, name => !!this.schema.getSchemaProperty(name), this.applied)) {
            this.applied.add(key);
            this.schema.registerOverride(key, undefined, value);
        }
    }
}
