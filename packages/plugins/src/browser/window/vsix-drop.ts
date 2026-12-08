import type {} from '@theia/core/lib/electron-common/electron-api';
import { inject, injectable } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { ForgePluginCommands } from '@forge/core';
import { InstallVsixRequest, isVsixDrop } from '../../common/window/plugins-window-protocol.js';

function hasFiles(transfer: DataTransfer | null): boolean {
    return !!transfer && Array.from(transfer.types).includes('Files');
}

/**
 * `.vsix` dropped anywhere on the project window installs it (`forge.plugins.installVsix`, interactive: an
 * incompatible plugin asks first). Only drops where every file is a `.vsix` are taken (capture phase, before the
 * tree or the editor see them); other drops go on to their handlers untouched. A file dragged over an area that
 * accepts nothing is accepted here so a `.vsix` can land anywhere; a non-vsix drop there is swallowed instead of
 * letting Chromium navigate the view to the file.
 */
@injectable()
export class VsixDropContribution implements FrontendApplicationContribution {

    @inject(CommandRegistry) protected readonly commands!: CommandRegistry;

    protected installing: Promise<void> = Promise.resolve();

    onStart(): void {
        window.addEventListener('dragover', event => {
            if (!event.defaultPrevented && hasFiles(event.dataTransfer)) {
                event.preventDefault();
                event.dataTransfer!.dropEffect = 'copy';
            }
        });
        window.addEventListener('drop', event => this.onDropCapture(event), true);
        window.addEventListener('drop', event => {
            if (!event.defaultPrevented && hasFiles(event.dataTransfer)) {
                event.preventDefault();
            }
        });
    }

    protected onDropCapture(event: DragEvent): void {
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (!isVsixDrop(files.map(file => file.name))) {
            return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        const paths = files.map(file => window.electronTheiaCore?.getPathForFile(file)).filter((path): path is string => !!path);
        for (const path of paths) {
            const request: InstallVsixRequest = { path, interactive: true };
            this.installing = this.installing
                .then(() => this.commands.executeCommand(ForgePluginCommands.INSTALL_VSIX, request))
                .then(() => undefined, error => console.error(`Forge: could not install ${path}`, error));
        }
    }
}
