import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { injectable } from '@theia/core/shared/inversify';
import { BackendApplicationContribution } from '@theia/core/lib/node/backend-application';
import { forgeHomeDir } from '@forge/core/lib/common/forge-home';
import {
    defaultShell, mergePath, parseShellEnvOutput, serializeShellEnvCache, SHELL_ENV_ARGS, SHELL_ENV_CACHE_FILE,
    SHELL_ENV_PROBE_ENV, SHELL_PATH_SOURCE_ENV
} from '../common/shell-env.js';

/** With a cached PATH the probe waits until startup is over; a provisional PATH is fixed as soon as possible. */
const CACHED_REFRESH_DELAY_MS = 5_000;
const PROBE_TIMEOUT_MS = 15_000;

/**
 * Backend half of the PATH cache (common/shell-env.ts): runs the login shell asynchronously, updates the backend's
 * `process.env.PATH` (terminals, git and plugin hosts spawned later inherit it) and rewrites
 * `<FORGE_HOME>/shell-env.json` for the next launch.
 */
@injectable()
export class ShellEnvRefresher implements BackendApplicationContribution {

    protected refreshing: Promise<void> | undefined;

    initialize(): void {
        if (process.platform === 'win32') {
            return;
        }
        const source = process.env[SHELL_PATH_SOURCE_ENV];
        // Not inherited by terminals and plugin hosts.
        delete process.env[SHELL_PATH_SOURCE_ENV];
        const delay = source === 'cache' ? CACHED_REFRESH_DELAY_MS : 0;
        const timer = setTimeout(() => this.refresh(), delay);
        timer.unref();
    }

    /** Resolves when the login PATH is applied (or the probe failed and the current PATH stays). */
    refresh(): Promise<void> {
        if (!this.refreshing) {
            this.refreshing = this.doRefresh().finally(() => {
                this.refreshing = undefined;
            });
        }
        return this.refreshing;
    }

    protected async doRefresh(): Promise<void> {
        const started = Date.now();
        const shell = defaultShell(safeUserShell(), process.env);
        const shellPath = await this.probe(shell) ?? await this.probeFallbacks(shell);
        if (!shellPath) {
            console.warn(`Forge startup: could not read PATH from the login shell ${shell}; keeping ${process.env.PATH}`);
            return;
        }
        process.env.PATH = mergePath(shellPath, process.env.PATH);
        console.debug(`Forge startup: login shell PATH applied in ${Date.now() - started} ms`);
        await this.writeCache(shell, shellPath);
    }

    protected async probeFallbacks(failed: string): Promise<string | undefined> {
        for (const shell of ['/bin/zsh', '/bin/bash'].filter(candidate => candidate !== failed)) {
            const result = await this.probe(shell);
            if (result) {
                return result;
            }
        }
        return undefined;
    }

    protected probe(shell: string): Promise<string | undefined> {
        return new Promise(resolve => {
            execFile(shell, [...SHELL_ENV_ARGS], {
                env: { ...process.env, ...SHELL_ENV_PROBE_ENV },
                timeout: PROBE_TIMEOUT_MS,
                maxBuffer: 16 * 1024 * 1024,
                encoding: 'utf8'
            }, (error, stdout) => {
                const env = error ? undefined : parseShellEnvOutput(stdout);
                resolve(env?.PATH || undefined);
            });
        });
    }

    protected async writeCache(shell: string, shellPath: string): Promise<void> {
        const file = path.join(forgeHomeDir(process.env, os.homedir()), SHELL_ENV_CACHE_FILE);
        const temp = `${file}.${process.pid}.tmp`;
        try {
            await fs.mkdir(path.dirname(file), { recursive: true });
            await fs.writeFile(temp, serializeShellEnvCache(shell, shellPath, Date.now()));
            await fs.rename(temp, file);
        } catch (error) {
            console.warn(`Forge startup: could not write ${file}`, error);
            await fs.rm(temp, { force: true }).catch(() => undefined);
        }
    }
}

function safeUserShell(): string | undefined {
    try {
        return os.userInfo().shell ?? undefined;
    } catch {
        return undefined;
    }
}
