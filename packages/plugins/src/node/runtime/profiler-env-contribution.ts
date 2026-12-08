import * as fs from 'node:fs';
import * as path from 'node:path';
import { inject, injectable } from '@theia/core/shared/inversify';
import { PluginHostEnvironmentVariable } from '@theia/plugin-ext/lib/common/plugin-protocol';
import { PROFILER_DISABLE_ENV, PROFILER_HOOK_ENV, PROFILER_SOCKET_ENV, PROFILER_TOKEN_ENV } from '../../common/runtime/hook-protocol.js';
import { withRequire } from '../../common/runtime/node-options.js';
import { PluginProfilerHub } from './profiler-hub.js';

/** File name of the bundled hook next to the backend bundle (applications/electron/esbuild.mjs). */
export const PROFILER_HOOK_FILE = 'forge-plugin-profiler-hook.cjs';

/** The hook bundle: lib/backend/forge-plugin-profiler-hook.cjs next to the backend bundle; undefined when not built. */
export function profilerHookPath(): string | undefined {
    const file = path.join(import.meta.dirname, PROFILER_HOOK_FILE);
    return fs.existsSync(file) ? file : undefined;
}

/** Connection-scoped token of this frontend connection's plugin host. */
@injectable()
export class PluginProfilerConnection {
    @inject(PluginProfilerHub) protected readonly hub!: PluginProfilerHub;

    protected tokenValue: string | undefined;

    get token(): string {
        if (!this.tokenValue) {
            this.tokenValue = this.hub.newToken();
        }
        return this.tokenValue;
    }
}

/**
 * Connection-scoped: Theia's HostedPluginProcess of this connection calls it for the env of each plugin host it
 * forks. Adds `--require <hook>` to NODE_OPTIONS (the Electron binary in run-as-node mode honours it), the
 * socket of the profiler hub and this connection's token. `FORGE_PLUGIN_PROFILER=0` in the backend env turns
 * it off.
 */
@injectable()
export class PluginProfilerEnvContribution implements PluginHostEnvironmentVariable {

    @inject(PluginProfilerHub) protected readonly hub!: PluginProfilerHub;
    @inject(PluginProfilerConnection) protected readonly connection!: PluginProfilerConnection;

    process(env: NodeJS.ProcessEnv): void {
        try {
            if (process.env[PROFILER_DISABLE_ENV] === '0') {
                return;
            }
            const hook = profilerHookPath();
            if (!hook) {
                return;
            }
            const socket = this.hub.ensureListening();
            if (!socket) {
                return;
            }
            env.NODE_OPTIONS = withRequire(env.NODE_OPTIONS, hook);
            env[PROFILER_HOOK_ENV] = hook;
            env[PROFILER_SOCKET_ENV] = socket;
            env[PROFILER_TOKEN_ENV] = this.connection.token;
        } catch (error) {
            console.warn('Forge Plugin Profiler: the plugin host starts without the profiler', error);
        }
    }
}
