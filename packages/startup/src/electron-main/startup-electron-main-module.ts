import { ContainerModule } from '@theia/core/shared/inversify';
import { app } from '@theia/core/electron-shared/electron';
import { ElectronMainApplication } from '@theia/core/lib/electron-main/electron-main-application';
import { ForgeProjectsMainApplication } from '@forge/projects/lib/electron-main/forge-projects-main-application';
import { mergeFeatureList, NETWORK_SERVICE_IN_PROCESS_ENV, NETWORK_SERVICE_IN_PROCESS_FEATURE } from '../common/chromium-switches.js';
import { rendererJsFlags } from '../common/process-flags.js';
import { StartupMainApplication } from './startup-main-application.js';

/**
 * Chromium switches must be set before `ready` (features) or before the first renderer starts (`--js-flags`).
 * Other modules append `--js-flags` too (projects: `--expose-gc`), so the value is merged, at load and once more on
 * `ready` in case a module loaded after this one replaced it.
 */
function applySwitches(): void {
    app.commandLine.appendSwitch('js-flags', rendererJsFlags(app.commandLine.getSwitchValue('js-flags'), process.env));
    if (process.env[NETWORK_SERVICE_IN_PROCESS_ENV] !== '0') {
        // The network service runs as a thread of the main process instead of its own process (~8 MB).
        app.commandLine.appendSwitch('enable-features',
            mergeFeatureList(app.commandLine.getSwitchValue('enable-features'), NETWORK_SERVICE_IN_PROCESS_FEATURE));
    }
}
applySwitches();
app.once('will-finish-launching', applySwitches);

/** @forge/startup (stage 7). See docs/stage7-design.md «Производительность». */
export default new ContainerModule((bind, _unbind, _isBound, rebind) => {
    bind(StartupMainApplication).toSelf().inSingletonScope();
    rebind(ForgeProjectsMainApplication).toService(StartupMainApplication);
    rebind(ElectronMainApplication).toService(StartupMainApplication);
});
