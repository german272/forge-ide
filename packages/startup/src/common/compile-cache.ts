/**
 * V8 compile cache (Node's `module.enableCompileCache`) for Electron main and the backend (stage 7).
 *
 * Both are single multi-megabyte esbuild bundles; with the cache their top-level compile is read from disk instead
 * of being redone on every start (backend: ~40 ms less to "entry point loaded"). The cache is machine-wide build
 * output, not user state, so it lives in the OS cache folder rather than in FORGE_HOME or the Electron profile:
 * Node keys entries by file and content hash, a rebuilt bundle simply replaces its entry.
 *
 * Electron main enables it for itself (bootstrap.ts) and hands it to the backend through `NODE_COMPILE_CACHE`;
 * the backend removes the variable at once, so terminals and plugin hosts it spawns don't inherit it.
 */

/** Set to `0` to disable the cache (e.g. to measure a start without it). */
export const COMPILE_CACHE_SWITCH_ENV = 'FORGE_COMPILE_CACHE';
/** Overrides the cache folder. */
export const COMPILE_CACHE_DIR_ENV = 'FORGE_COMPILE_CACHE_DIR';
/** Marks `NODE_COMPILE_CACHE` as set by Forge (not by the user), so the backend may remove it. */
export const COMPILE_CACHE_OWNED_ENV = 'FORGE_NODE_COMPILE_CACHE_OWNED';

export function compileCacheDir(env: Readonly<Record<string, string | undefined>>, homeDir: string): string | undefined {
    if (env[COMPILE_CACHE_SWITCH_ENV] === '0') {
        return undefined;
    }
    return env[COMPILE_CACHE_DIR_ENV] || `${homeDir.replace(/\/+$/, '')}/Library/Caches/Forge IDE/compile-cache`;
}

/**
 * Environment changes for the backend fork: pass the cache folder unless the user has their own `NODE_COMPILE_CACHE`
 * (then theirs stays and is not ours to remove).
 */
export function backendCompileCacheEnv(env: Readonly<Record<string, string | undefined>>, dir: string | undefined): Record<string, string> {
    if (!dir || env.NODE_COMPILE_CACHE) {
        return {};
    }
    return { NODE_COMPILE_CACHE: dir, [COMPILE_CACHE_OWNED_ENV]: '1' };
}

/** Backend side: the variables to delete so that child processes don't inherit Forge's cache folder. */
export function inheritedCompileCacheKeys(env: Readonly<Record<string, string | undefined>>): string[] {
    return env[COMPILE_CACHE_OWNED_ENV] === '1' ? ['NODE_COMPILE_CACHE', COMPILE_CACHE_OWNED_ENV] : [];
}
