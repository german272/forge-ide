import type { MenuDto } from '@theia/core/lib/electron-common/electron-api';
import { ForgeUpdateCommands } from '@forge/core';

/** The macOS application menu item, right after «About Forge IDE». */
export function withCheckForUpdates(appMenu: MenuDto, execute: () => void): MenuDto {
    const submenu = [...(appMenu.submenu ?? [])];
    if (submenu.some(item => item.id === ForgeUpdateCommands.CHECK)) {
        return appMenu;
    }
    const about = submenu.findIndex(item => item.role === 'about');
    submenu.splice(about + 1, 0, { id: ForgeUpdateCommands.CHECK, label: 'Check for Updates…', execute });
    return { ...appMenu, submenu };
}
