import { inject, injectable } from '@theia/core/shared/inversify';
import { CommandRegistry } from '@theia/core/lib/common/command';
import type { MenuDto } from '@theia/core/lib/electron-common/electron-api';
import { ElectronMainMenuFactory } from '@theia/core/lib/electron-browser/menu/electron-main-menu-factory';
import { ForgeUpdateCommands } from '@forge/core';
import { withCheckForUpdates } from './app-menu.js';

/** Rebinds ElectronMainMenuFactory only to extend the macOS app menu (Theia builds it outside the menu model). */
@injectable()
export class ForgeUpdaterMenuFactory extends ElectronMainMenuFactory {

    @inject(CommandRegistry) protected readonly forgeCommands!: CommandRegistry;

    protected override createOSXMenu(): MenuDto {
        return withCheckForUpdates(super.createOSXMenu(), () => {
            this.forgeCommands.executeCommand(ForgeUpdateCommands.CHECK).catch(error => console.error('Forge updater', error));
        });
    }
}
