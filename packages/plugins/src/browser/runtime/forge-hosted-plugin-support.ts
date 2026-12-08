import { inject, injectable } from '@theia/core/shared/inversify';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import { HostedPluginSupport } from '@theia/plugin-ext/lib/hosted/browser/hosted-plugin';
import { DeployedPlugin, PluginIdentifiers } from '@theia/plugin-ext/lib/common/plugin-protocol';
import { PluginToolDefaults } from './plugin-tool-defaults.js';
import { ForgePluginProjectEnablement } from './project-enablement.js';

/**
 * Theia's frontend plugin support with per-project enablement: the project's settings are loaded before the
 * plugins are synced, and plugins disabled for the project are not accepted — their contributions are not
 * registered and their code never reaches this project's plugin host. Compatibility defaults for plugin settings
 * (bundled tool paths, see PluginToolDefaults) are fetched in the same step, before contributions load.
 */
@injectable()
export class ForgeHostedPluginSupport extends HostedPluginSupport {

    @inject(ForgePluginProjectEnablement) protected readonly projectEnablement!: ForgePluginProjectEnablement;
    @inject(PluginToolDefaults) protected readonly toolDefaults!: PluginToolDefaults;

    protected override afterStart(): void {
        super.afterStart();
        this.onDidChangePlugins(() => this.projectEnablement.pluginsChanged());
    }

    protected override async beforeSyncPlugins(toDisconnect: DisposableCollection): Promise<void> {
        await super.beforeSyncPlugins(toDisconnect);
        await Promise.all([this.projectEnablement.loadForSync(), this.toolDefaults.ready()]);
    }

    protected override acceptPlugin(plugin: DeployedPlugin): boolean {
        if (!super.acceptPlugin(plugin)) {
            return false;
        }
        return !this.projectEnablement.rejectsPlugin(PluginIdentifiers.componentsToUnversionedId(plugin.metadata.model));
    }
}
