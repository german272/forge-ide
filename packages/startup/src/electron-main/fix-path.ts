import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { forgeHomeDir } from '@forge/core/lib/common/forge-home';
import {
    defaultShell, mergePath, parseShellEnvCache, provisionalPath, SHELL_ENV_CACHE_FILE, SHELL_PATH_SOURCE_ENV, ShellPathSource
} from '../common/shell-env.js';

/**
 * Replacement of `@theia/core/electron-shared/fix-path` (esbuild alias in applications/electron/esbuild.mjs).
 * Theia calls it first thing in Electron main; the original runs `$SHELL -ilc env` synchronously (0.4–0.6 s).
 * This one only reads files (~1 ms) and leaves the login shell to the backend (`ShellEnvRefresher`), see
 * common/shell-env.ts. Keep the imports minimal: it runs before anything else is loaded.
 */
export default function fixPath(): void {
    if (process.platform === 'win32') {
        return;
    }
    const started = performance.now();
    const env = process.env;
    let passwdShell: string | undefined;
    try {
        passwdShell = os.userInfo().shell ?? undefined;
    } catch {
        passwdShell = undefined;
    }
    const shell = defaultShell(passwdShell, env);
    const cacheFile = path.join(forgeHomeDir(env, os.homedir()), SHELL_ENV_CACHE_FILE);
    const cache = parseShellEnvCache(readText(cacheFile), shell);
    let source: ShellPathSource;
    if (cache) {
        env.PATH = mergePath(cache.path, env.PATH);
        source = 'cache';
    } else {
        env.PATH = provisionalPath({
            homeDir: os.homedir(),
            etcPaths: readText('/etc/paths'),
            etcPathsD: readPathsD('/etc/paths.d'),
            inheritedPath: env.PATH,
            isDirectory
        });
        source = 'provisional';
    }
    env[SHELL_PATH_SOURCE_ENV] = source;
    console.debug(`Forge startup: PATH from ${source} in ${(performance.now() - started).toFixed(1)} ms`);
}

function readText(file: string): string | undefined {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch {
        return undefined;
    }
}

function readPathsD(dir: string): string[] {
    try {
        return fs.readdirSync(dir).sort().map(name => readText(path.join(dir, name)) ?? '');
    } catch {
        return [];
    }
}

function isDirectory(dir: string): boolean {
    try {
        return fs.statSync(dir).isDirectory();
    } catch {
        return false;
    }
}
