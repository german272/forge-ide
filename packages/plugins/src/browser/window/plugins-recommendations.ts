import { inject, injectable } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { StorageService } from '@theia/core/lib/browser/storage-service';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import { PreferenceService } from '@theia/core/lib/common/preferences/preference-service';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { HostedPluginServer, PluginIdentifiers } from '@theia/plugin-ext/lib/common/plugin-protocol';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { ForgePluginCommands } from '@forge/core';
import { missingRecommendations, parseExtensionsJson, unannouncedRecommendations } from '../../common/window/extensions-json.js';
import { unsupportedExtensionById } from '../../common/window/unsupported-extensions.js';

/** Project state key: recommendations already announced (the notification shows only for new ones). */
const ANNOUNCED_KEY = 'forge.plugins.announcedRecommendations';
/** Theia's (and VS Code's) switch for recommendation notifications. */
const IGNORE_RECOMMENDATIONS = 'extensions.ignoreRecommendations';
/** After the layout: off the startup path. */
const CHECK_DELAY_MS = 4_000;

/** Reads `.vscode/extensions.json` of every workspace root; lower-case ids, unwanted ones removed. */
export async function readProjectRecommendations(workspace: WorkspaceService, files: FileService): Promise<string[]> {
    const ids: string[] = [];
    for (const root of await workspace.roots) {
        const uri = root.resource.resolve('.vscode/extensions.json');
        try {
            if (!await files.exists(uri)) {
                continue;
            }
            const parsed = parseExtensionsJson((await files.read(uri)).value);
            if (parsed.error) {
                console.warn(`Forge: ${uri.path.fsPath()}: ${parsed.error}`);
            }
            parsed.recommendations.filter(id => !ids.includes(id)).forEach(id => ids.push(id));
        } catch (error) {
            console.warn(`Forge: could not read ${uri.toString()}`, error);
        }
    }
    return ids;
}

/**
 * «This project recommends N plugins» on project open: the plugins of `.vscode/extensions.json` that are not
 * installed (unsupported Microsoft ones excluded: they cannot be installed). Shown once per new set of ids
 * (state of the project), never with `extensions.ignoreRecommendations`.
 */
@injectable()
export class PluginsRecommendationsContribution implements FrontendApplicationContribution {

    @inject(WorkspaceService) protected readonly workspace!: WorkspaceService;
    @inject(FileService) protected readonly files!: FileService;
    @inject(HostedPluginServer) protected readonly pluginServer!: HostedPluginServer;
    @inject(MessageService) protected readonly messages!: MessageService;
    @inject(CommandRegistry) protected readonly commands!: CommandRegistry;
    @inject(StorageService) protected readonly storage!: StorageService;
    @inject(PreferenceService) protected readonly preferences!: PreferenceService;

    onDidInitializeLayout(): void {
        setTimeout(() => this.check().catch(error => console.warn('Forge: plugin recommendations check failed', error)), CHECK_DELAY_MS);
    }

    async check(): Promise<void> {
        await this.preferences.ready;
        if (this.preferences.get<boolean>(IGNORE_RECOMMENDATIONS, false)) {
            return;
        }
        const recommended = (await readProjectRecommendations(this.workspace, this.files)).filter(id => !unsupportedExtensionById(id));
        if (recommended.length === 0) {
            return;
        }
        const installed = (await this.pluginServer.getInstalledPluginIds()).map(id => PluginIdentifiers.unversionedFromVersioned(id));
        const missing = missingRecommendations(recommended, installed);
        const announced = await this.storage.getData<string[]>(ANNOUNCED_KEY, []);
        if (unannouncedRecommendations(missing, announced).length === 0) {
            return;
        }
        await this.storage.setData(ANNOUNCED_KEY, [...new Set([...announced, ...missing])]);
        const count = missing.length === 1 ? '1 plugin' : `${missing.length} plugins`;
        const list = missing.length <= 3 ? `: ${missing.join(', ')}` : '';
        const show = 'Show Recommendations';
        const choice = await this.messages.info(`This project recommends ${count}${list}.`, show);
        if (choice === show) {
            await this.commands.executeCommand(ForgePluginCommands.SHOW_RECOMMENDATIONS);
        }
    }
}
