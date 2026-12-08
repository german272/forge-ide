import * as module from 'node:module';
import { injectable } from '@theia/core/shared/inversify';
import { BackendApplicationContribution } from '@theia/core/lib/node/backend-application';

const FLUSH_DELAY_MS = 5_000;

/**
 * Writes the backend's V8 compile cache to disk shortly after start (common/compile-cache.ts): Node only does it
 * on a clean exit, and the backend is usually killed together with Electron.
 */
@injectable()
export class CompileCacheFlusher implements BackendApplicationContribution {

    onStart(): void {
        if (!module.getCompileCacheDir?.()) {
            return;
        }
        setTimeout(() => {
            try {
                module.flushCompileCache();
            } catch (error) {
                console.warn('Forge startup: could not write the compile cache', error);
            }
        }, FLUSH_DELAY_MS).unref();
    }
}
