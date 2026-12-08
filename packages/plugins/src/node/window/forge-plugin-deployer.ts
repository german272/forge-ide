import { inject, injectable } from '@theia/core/shared/inversify';
import { PluginDeployOptions, PluginDeployerEntry, PluginType } from '@theia/plugin-ext';
import { PluginDeployerImpl } from '@theia/plugin-ext/lib/main/node/plugin-deployer-impl';
import { PluginDeployerResolverContextImpl } from '@theia/plugin-ext/lib/main/node/plugin-deployer-resolver-context-impl';
import { VsixReinstallResolver } from './vsix-reinstall-resolver.js';

/**
 * Routes `local-file:<path>.vsix` entries to VsixReinstallResolver (reinstall of an identical version replaces
 * it). Theia picks the first accepting PluginDeployerResolver of a multi-binding, where its own vsix resolver
 * comes first, so the order is set here rather than by adding one more resolver.
 */
@injectable()
export class ForgePluginDeployer extends PluginDeployerImpl {

    @inject(VsixReinstallResolver)
    protected readonly vsixReinstallResolver!: VsixReinstallResolver;

    override async resolvePlugin(pluginId: string, type: PluginType = PluginType.System, options?: PluginDeployOptions): Promise<PluginDeployerEntry[]> {
        if (!this.vsixReinstallResolver.accept(pluginId)) {
            return super.resolvePlugin(pluginId, type, options);
        }
        const context = new PluginDeployerResolverContextImpl(this.vsixReinstallResolver, pluginId);
        await this.vsixReinstallResolver.resolve(context);
        return context.getPlugins().map(entry => {
            entry.type = type;
            return entry;
        });
    }
}
