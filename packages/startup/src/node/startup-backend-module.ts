import { ContainerModule } from '@theia/core/shared/inversify';
import { BackendApplicationContribution } from '@theia/core/lib/node/backend-application';
import { TheiaLocalizationContribution } from '@theia/core/lib/node/i18n/theia-localization-contribution';
import { FileSystemWatcherService } from '@theia/filesystem/lib/common/filesystem-watcher-protocol';
import { createParcelFileSystemWatcherService } from '@theia/filesystem/lib/node/filesystem-backend-module';
import { inheritedCompileCacheKeys } from '../common/compile-cache.js';
import { CompileCacheFlusher } from './compile-cache-flusher.js';
import { LazyTheiaLocalizationContribution } from './lazy-theia-localization-contribution.js';
import { ShellEnvRefresher } from './shell-env-refresher.js';

// The backend got Forge's V8 compile cache folder from Electron main (common/compile-cache.ts). Node has read it
// at process start; drop it before anything spawns terminals or plugin hosts, which would inherit it.
for (const key of inheritedCompileCacheKeys(process.env)) {
    delete process.env[key];
}

/** FORGE_WATCHER_IN_PROCESS=0 restores Theia's separate file watcher process. */
const WATCHER_IN_PROCESS = process.env.FORGE_WATCHER_IN_PROCESS !== '0';

/** @forge/startup (stage 7): startup speed and memory. See docs/stage7-design.md «Производительность». */
export default new ContainerModule((bind, _unbind, _isBound, rebind) => {
    bind(ShellEnvRefresher).toSelf().inSingletonScope();
    bind(BackendApplicationContribution).toService(ShellEnvRefresher);
    bind(CompileCacheFlusher).toSelf().inSingletonScope();
    bind(BackendApplicationContribution).toService(CompileCacheFlusher);

    if (process.env.FORGE_LAZY_TRANSLATIONS !== '0') {
        // Translations of Theia's 14 languages are loaded on demand instead of all at startup.
        bind(LazyTheiaLocalizationContribution).toSelf().inSingletonScope();
        rebind(TheiaLocalizationContribution).toService(LazyTheiaLocalizationContribution);
    }

    if (WATCHER_IN_PROCESS) {
        // @parcel/watcher is native (FSEvents threads); its JS side is a thin dispatcher. A separate Node process
        // for it costs ~33 MB; in the backend it costs a few MB.
        rebind(FileSystemWatcherService).toDynamicValue(ctx => createParcelFileSystemWatcherService(ctx)).inSingletonScope();
    }
});
