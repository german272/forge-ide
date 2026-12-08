import * as module from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { backendCompileCacheEnv, compileCacheDir } from '../common/compile-cache.js';

/**
 * Entry of `lib/backend/electron-main.js` (applications/electron/esbuild.mjs): enables the V8 compile cache, then
 * loads Theia's generated Electron main, bundled next to it as `electron-main-bundle.js`. The cache must be on
 * before the big bundle is compiled, hence a separate tiny entry. See common/compile-cache.ts.
 */
const FLUSH_DELAY_MS = 5_000;

const dir = compileCacheDir(process.env, os.homedir());
if (dir) {
    try {
        Object.assign(process.env, backendCompileCacheEnv(process.env, dir));
        module.enableCompileCache(dir);
    } catch (error) {
        console.warn('Forge startup: no compile cache', error);
    }
}

// Top-level await: Electron fires `ready` only after the entry is evaluated, so command-line switches and protocol
// registrations of the bundle still happen before it, exactly as when the bundle itself was the entry.
try {
    await import(pathToFileURL(path.join(import.meta.dirname, 'electron-main-bundle.js')).href);
} catch (error) {
    console.error('Forge: failed to load Electron main', error);
    process.exit(1);
}
// Node writes the cache on a clean exit only; benchmarks and crashes kill the process.
setTimeout(() => {
    try {
        module.flushCompileCache();
    } catch {
        // No cache enabled or the folder is not writable: nothing to keep.
    }
}, FLUSH_DELAY_MS).unref();
