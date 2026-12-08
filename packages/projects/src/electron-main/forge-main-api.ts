import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { BrowserWindow, Menu, ipcMain } from '@theia/core/electron-shared/electron';
import type { IpcMainEvent, WebContents } from '@theia/core/electron-shared/electron';
import { isOSX } from '@theia/core/lib/common/os';
import { CHANNEL_OPEN_DEVTOOLS_FOR_WINDOW, CHANNEL_SET_MENU, CHANNEL_SET_ZOOM_LEVEL, InternalMenuDto } from '@theia/core/lib/electron-common/electron-api';
import { TheiaMainApi } from '@theia/core/lib/electron-main/electron-api-main';
import { ElectronMainApplication } from '@theia/core/lib/electron-main/electron-main-application';
import { ProjectWindowManager } from './project-window-manager.js';

interface StoredMenu {
    readonly menuId: number;
    readonly menu: InternalMenuDto[] | undefined;
}

/**
 * Theia's main-process API with project views in mind:
 * - every view sends its application menu; only the active view's menu is applied, and it is
 *   re-applied on every switch (otherwise the last view to send it wins, and menu clicks would go
 *   to a hidden project);
 * - zoom and "open devtools" of the main window act on the sending view, not on the empty host page.
 */
@injectable()
export class ForgeMainApi extends TheiaMainApi {

    @inject(ProjectWindowManager)
    protected readonly windows!: ProjectWindowManager;

    protected readonly menus = new Map<number, StoredMenu>();

    @postConstruct()
    protected initForge(): void {
        this.windows.onDidChangeActiveView(webContents => {
            const stored = webContents && this.menus.get(webContents.id);
            if (webContents && stored) {
                this.applyMenu(webContents, stored);
            }
        });
    }

    override onStart(application: ElectronMainApplication): void {
        super.onStart(application);
        ipcMain.removeAllListeners(CHANNEL_SET_MENU);
        ipcMain.on(CHANNEL_SET_MENU, (event: IpcMainEvent, menuId: number, menu: InternalMenuDto[] | undefined) => {
            const sender = event.sender;
            if (!this.menus.has(sender.id)) {
                const id = sender.id;
                sender.once('destroyed', () => this.menus.delete(id));
            }
            const stored: StoredMenu = { menuId, menu };
            this.menus.set(sender.id, stored);
            if (this.ownsMenu(sender)) {
                this.applyMenu(sender, stored);
            }
        });
        ipcMain.removeAllListeners(CHANNEL_SET_ZOOM_LEVEL);
        ipcMain.on(CHANNEL_SET_ZOOM_LEVEL, (event: IpcMainEvent, zoomLevel: number, windowName?: string) => {
            const target = this.targetWebContents(event, windowName);
            if (target) {
                target.setZoomLevel(zoomLevel);
            } else {
                console.warn(`There is no known window '${windowName}'. Thus, the zoom level could not be set.`);
            }
        });
        ipcMain.removeAllListeners(CHANNEL_OPEN_DEVTOOLS_FOR_WINDOW);
        ipcMain.on(CHANNEL_OPEN_DEVTOOLS_FOR_WINDOW, (event: IpcMainEvent, windowName?: string) => {
            const target = this.targetWebContents(event, windowName);
            if (target) {
                target.openDevTools();
            } else {
                console.warn(`There is no known window '${windowName}'. Thus, the devtools could not be opened.`);
            }
        });
    }

    /** The active project view owns the menu; anything that is not a project view keeps Theia's behaviour. */
    protected ownsMenu(sender: WebContents): boolean {
        if (!this.windows.isProjectView(sender)) {
            return true;
        }
        return this.windows.activeWebContents()?.id === sender.id;
    }

    protected applyMenu(sender: WebContents, stored: StoredMenu): void {
        // eslint-disable-next-line no-null/no-null
        const electronMenu = stored.menu ? Menu.buildFromTemplate(this.fromMenuDto(sender, stored.menuId, stored.menu)) : null;
        if (isOSX) {
            Menu.setApplicationMenu(electronMenu);
        } else {
            BrowserWindow.fromWebContents(sender)?.setMenu(electronMenu);
        }
    }

    /** A named (secondary) window, else the sender itself (a project view or a plain window). */
    protected targetWebContents(event: IpcMainEvent, windowName?: string): WebContents | undefined {
        if (windowName) {
            return this.resolveWindow(event, windowName)?.webContents;
        }
        return event.sender;
    }
}
