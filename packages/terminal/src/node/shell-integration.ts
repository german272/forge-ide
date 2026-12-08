import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { ShellKind, hasShellIntegration } from '../common/shell-profiles.js';
import { BASH_INTEGRATION, FISH_INTEGRATION, ZSH_ENV, ZSH_INTEGRATION, ZSH_LOGIN, ZSH_PROFILE, ZSH_RC } from './shell-integration-scripts.js';

/** Paths of the materialized integration scripts. */
export interface IntegrationFiles {
    /** ZDOTDIR for zsh (.zshenv, .zprofile, .zshrc, .zlogin, forge-integration.zsh). */
    readonly zshDir: string;
    /** --rcfile for bash. */
    readonly bashRc: string;
    readonly fishScript: string;
}

const FILES: ReadonlyArray<readonly [string, string]> = [
    ['zsh/.zshenv', ZSH_ENV],
    ['zsh/.zprofile', ZSH_PROFILE],
    ['zsh/.zshrc', ZSH_RC],
    ['zsh/.zlogin', ZSH_LOGIN],
    ['zsh/forge-integration.zsh', ZSH_INTEGRATION],
    ['forge-integration.bash', BASH_INTEGRATION],
    ['forge-integration.fish', FISH_INTEGRATION]
];

/** Version of the scripts: a new directory per content change, so running shells never see a half-written file. */
export function scriptsVersion(): string {
    const hash = createHash('sha1');
    for (const [name, content] of FILES) {
        hash.update(name).update('\0').update(content).update('\0');
    }
    return hash.digest('hex').substring(0, 12);
}

/** Writes the scripts to `<baseDir>/shell-integration/<version>/` (skips files that are already there). */
export async function materializeIntegrationScripts(baseDir: string): Promise<IntegrationFiles> {
    const dir = path.join(baseDir, 'shell-integration', scriptsVersion());
    await fs.mkdir(path.join(dir, 'zsh'), { recursive: true });
    await Promise.all(FILES.map(async ([name, content]) => {
        const file = path.join(dir, name);
        try {
            if (await fs.readFile(file, 'utf8') === content) {
                return;
            }
        } catch {
            // Missing: write it.
        }
        const temp = `${file}.${process.pid}.tmp`;
        await fs.writeFile(temp, content, { mode: 0o644 });
        await fs.rename(temp, file);
    }));
    return {
        zshDir: path.join(dir, 'zsh'),
        bashRc: path.join(dir, 'forge-integration.bash'),
        fishScript: path.join(dir, 'forge-integration.fish')
    };
}

export interface ShellLaunch {
    readonly shell: string;
    readonly args: string[];
    readonly env: Record<string, string>;
    /** Our integration is injected: shell events will arrive. */
    readonly integration: boolean;
}

/** Variables of the terminal the IDE was started from: they would make shells think they run in iTerm / Terminal.app. */
const FOREIGN_TERMINAL_VARIABLES = ['TERM_PROGRAM_VERSION', 'LC_TERMINAL', 'LC_TERMINAL_VERSION', 'ITERM_SESSION_ID', 'ITERM_PROFILE', 'TERM_SESSION_ID'];

/**
 * When the IDE itself was started by a package manager script (`yarn start`, `yarn e2e`), yarn / npm put
 * their own variables into its environment: `npm_*`, `INIT_CWD`, `NODE`, a `PREFIX` from their config
 * and PATH entries for `node_modules/.bin`. Shells must not inherit them: e.g. nvm refuses to load
 * with PREFIX set, and `npm` then is not found in the IDE terminal. Pure; returns a new object.
 */
export function stripPackageManagerEnv(baseEnv: Readonly<Record<string, string>>): Record<string, string> {
    const env: Record<string, string> = { ...baseEnv };
    const fromPackageManager = env.npm_lifecycle_event !== undefined || env.npm_config_user_agent !== undefined || env.npm_execpath !== undefined;
    if (!fromPackageManager) {
        return env;
    }
    for (const name of Object.keys(env)) {
        if (name.startsWith('npm_')) {
            delete env[name];
        }
    }
    delete env.INIT_CWD;
    delete env.NODE;
    delete env.PREFIX;
    if (env.PATH !== undefined) {
        env.PATH = env.PATH.split(':')
            .filter(entry => !/[\\/]yarn--[^\\/]*$/.test(entry) && !/[\\/]node_modules[\\/]\.bin$/.test(entry)
                && !/[\\/]node-gyp-bin$/.test(entry) && !/[\\/]\.config[\\/]yarn[\\/]link[\\/]/.test(entry))
            .join(':');
    }
    return env;
}

const BASH_LOGIN_ARGS = new Set(['-l', '--login', '-il', '-li']);
const BASH_SAFE_ARGS = new Set([...BASH_LOGIN_ARGS, '-i']);

/**
 * Adds our shell integration to a shell launch (pure). Shells started with arguments we do not
 * understand (`-c`, scripts, `--norc`, `-f`…) are launched unchanged, without integration.
 */
export function injectShellIntegration(
    kind: ShellKind, shell: string, args: readonly string[], baseEnv: Readonly<Record<string, string>>, files: IntegrationFiles | undefined
): ShellLaunch {
    const env = stripPackageManagerEnv(baseEnv);
    for (const name of FOREIGN_TERMINAL_VARIABLES) {
        delete env[name];
    }
    env.TERM_PROGRAM = 'forge';
    const plain: ShellLaunch = { shell, args: [...args], env, integration: false };
    if (!files || !hasShellIntegration(kind)) {
        return plain;
    }
    switch (kind) {
        case 'zsh': {
            if (args.some(arg => arg !== '-l' && arg !== '--login' && arg !== '-i')) {
                return plain;
            }
            if (env.ZDOTDIR !== undefined) {
                env.FORGE_USER_ZDOTDIR = env.ZDOTDIR;
            }
            env.ZDOTDIR = files.zshDir;
            return { shell, args: [...args], env, integration: true };
        }
        case 'bash':
        case 'git-bash': {
            if (args.some(arg => !BASH_SAFE_ARGS.has(arg))) {
                return plain;
            }
            if (args.some(arg => BASH_LOGIN_ARGS.has(arg))) {
                env.FORGE_SHELL_LOGIN = '1';
            }
            const rcfile = kind === 'git-bash' ? files.bashRc.replace(/\\/g, '/') : files.bashRc;
            return { shell, args: ['--rcfile', rcfile, '-i'], env, integration: true };
        }
        case 'fish': {
            if (args.some(arg => arg !== '-l' && arg !== '--login' && arg !== '-i' && arg !== '--interactive')) {
                return plain;
            }
            const quoted = `'${files.fishScript.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
            return { shell, args: [...args, '--init-command', `source ${quoted}`], env, integration: true };
        }
        default:
            return plain;
    }
}
