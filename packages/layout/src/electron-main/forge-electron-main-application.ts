import { injectable } from '@theia/core/shared/inversify';
import type { WebContents } from '@theia/core/electron-shared/electron';
import { ElectronMainApplication } from '@theia/core/lib/electron-main/electron-main-application';
import { TheiaBrowserWindowOptions } from '@theia/core/lib/electron-main/theia-electron-window';
import { forgeWindowChrome } from '../common/window-chrome.js';

/**
 * Main window without the system title bar: the Forge title bar (packages/layout) draws it.
 * - macOS: `titleBarStyle: 'hidden'`, the native traffic lights stay at the top left;
 * - Windows/Linux: frameless window, the title bar renders minimise/maximise/close.
 *
 * Theia itself is kept in its "native" title bar mode, so it never builds its own custom title bar
 * in the top panel and the `window.titleBarStyle` preference has no effect.
 */
@injectable()
export class ForgeElectronMainApplication extends ElectronMainApplication {

    protected override getTitleBarStyle(): 'native' | 'custom' {
        return 'native';
    }

    override setTitleBarStyle(webContents: WebContents): void {
        // The Forge title bar does not depend on the preference: keep the window state as it is.
        this.saveState(webContents);
    }

    protected override getDefaultOptions(): TheiaBrowserWindowOptions {
        return { ...super.getDefaultOptions(), ...forgeWindowChrome(process.platform) };
    }

    override async getLastWindowOptions(): Promise<TheiaBrowserWindowOptions> {
        // The stored window state carries a `frame` flag from earlier runs: the Forge chrome wins.
        return { ...await super.getLastWindowOptions(), ...forgeWindowChrome(process.platform) };
    }
}
