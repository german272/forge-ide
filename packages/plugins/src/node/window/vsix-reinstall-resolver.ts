import * as path from 'path';
import * as fs from '@theia/core/shared/fs-extra';
import { injectable } from '@theia/core/shared/inversify';
import { PluginDeployerResolverContext, PluginIdentifiers } from '@theia/plugin-ext';
import { LocalVSIXFilePluginDeployerResolver } from '@theia/plugin-ext-vscode/lib/node/local-vsix-file-plugin-deployer-resolver';
import {
    TMP_DIR_PREFIX, decompressExtension, existsInDeploymentDir, extractExtensionIdentityFromVsix, getExtensionDeploymentDir, getTempDir
} from '@theia/plugin-ext-vscode/lib/node/plugin-vscode-utils';

/**
 * `local-file:<path>.vsix` resolver that replaces an already deployed identical version (same id and version)
 * instead of failing with `DuplicateExtensionError`, like VS Code's reinstall. Needed by plugins that install
 * their own platform-specific package through `workbench.extensions.installExtension` (CodeLLDB downloads
 * `vscode-lldb` of the same version with the native debug adapter), and by `forge.plugins.installVsix`.
 *
 * The new package is unpacked next to the deployment dir and swapped in with two renames, so the plugin keeps
 * its path (`extensionPath` of a running plugin sees the new files at once). Code already loaded by a plugin
 * host keeps running until that host restarts. Other versions are unchanged: Theia's resolver handles them.
 */
@injectable()
export class VsixReinstallResolver extends LocalVSIXFilePluginDeployerResolver {

    override async resolveFromLocalPath(context: PluginDeployerResolverContext, localPath: string): Promise<void> {
        const components = await extractExtensionIdentityFromVsix(localPath, this.archiveExtractor);
        if (components) {
            const versionedId = PluginIdentifiers.componentsToVersionedId(components);
            if (await existsInDeploymentDir(this.environment, versionedId)) {
                context.addPlugin(versionedId, await this.replaceDeployment(versionedId, localPath));
                return;
            }
        }
        await super.resolveFromLocalPath(context, localPath);
    }

    protected async replaceDeployment(versionedId: PluginIdentifiers.VersionedId, vsixPath: string): Promise<string> {
        const target = await getExtensionDeploymentDir(this.environment, versionedId);
        // Both temp dirs live in the deployment dir (same volume, atomic renames) and use Theia's prefix for leftovers.
        const unpacked = await getTempDir(this.environment, TMP_DIR_PREFIX);
        try {
            await decompressExtension(vsixPath, unpacked, this.archiveExtractor);
        } catch (error) {
            await fs.remove(unpacked);
            throw error;
        }
        const trash = await getTempDir(this.environment, TMP_DIR_PREFIX);
        const previous = path.join(trash, 'previous');
        await fs.rename(target, previous);
        try {
            await fs.rename(unpacked, target);
        } catch (error) {
            await fs.rename(previous, target);
            await fs.remove(unpacked);
            await fs.remove(trash);
            throw error;
        }
        this.logger.info(`[${versionedId}]: replaced the deployed package with "${vsixPath}"`);
        // The replaced package of this exact version is not needed any more.
        fs.remove(trash).catch(error => this.logger.warn(`[${versionedId}]: could not remove "${trash}"`, error));
        return target;
    }
}
