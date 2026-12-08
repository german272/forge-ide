/**
 * Login-shell PATH without blocking startup (stage 7, docs/stage7-design.md «Производительность»).
 *
 * GUI apps on macOS don't inherit the PATH of the user's dotfiles. Theia fixes that with `fix-path`: a synchronous
 * `$SHELL -ilc env` as the very first thing of Electron main (0.4–0.6 s with a typical `.zshrc`). Forge instead:
 *
 * 1. Electron main (synchronous, ~1 ms): PATH = the cached login PATH from `<FORGE_HOME>/shell-env.json`; without
 *    a cache (first launch) a provisional PATH = what `path_helper` would build from `/etc/paths{,.d}` plus the
 *    well-known user tool folders that exist (Homebrew, ~/.local/bin, cargo, volta…), merged with the inherited PATH.
 * 2. Backend (asynchronous, off the critical path): runs the login shell once, sets the backend's PATH (inherited by
 *    terminals, git, plugin hosts started afterwards) and rewrites the cache for the next launch.
 *
 * Pure helpers only: no Node imports, callers pass file contents and probes.
 */

export const SHELL_ENV_CACHE_FILE = 'shell-env.json';
export const SHELL_ENV_CACHE_VERSION = 1;

/** Set by Electron main for the backend: where the PATH it got came from. */
export const SHELL_PATH_SOURCE_ENV = 'FORGE_SHELL_PATH_SOURCE';
export type ShellPathSource = 'cache' | 'provisional';

/** Arguments of the login shell; the delimiters cut away whatever the rc files print. */
export const SHELL_ENV_DELIMITER = '_FORGE_SHELL_ENV_DELIMITER_';
export const SHELL_ENV_ARGS: readonly string[] = [
    '-ilc',
    `echo -n "${SHELL_ENV_DELIMITER}"; command env; echo -n "${SHELL_ENV_DELIMITER}"; exit`
];
/** Same as `shell-env`: keep oh-my-zsh from updating itself or starting tmux inside the probe shell. */
export const SHELL_ENV_PROBE_ENV: Readonly<Record<string, string>> = {
    DISABLE_AUTO_UPDATE: 'true',
    ZSH_TMUX_AUTOSTARTED: 'true',
    ZSH_TMUX_AUTOSTART: 'false'
};

export interface ShellEnvCache {
    readonly version: number;
    /** The shell that produced `path`; a cache of another shell is ignored. */
    readonly shell: string;
    readonly path: string;
    /** Epoch ms. */
    readonly updatedAt: number;
}

// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /[\u001B\u009B][[\]()#;?]*(?:(?:(?:(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*|[a-zA-Z\d]+(?:;[-a-zA-Z\d/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

/** Environment printed by the probe shell (between the delimiters); undefined when the output has no delimiters. */
export function parseShellEnvOutput(stdout: string): Record<string, string> | undefined {
    const parts = stdout.split(SHELL_ENV_DELIMITER);
    if (parts.length < 3) {
        return undefined;
    }
    const result: Record<string, string> = {};
    for (const line of parts[1].replace(ANSI_PATTERN, '').split('\n')) {
        const eq = line.indexOf('=');
        if (eq > 0) {
            result[line.slice(0, eq)] = line.slice(eq + 1);
        }
    }
    return result;
}

export function parseShellEnvCache(text: string | undefined, shell: string): ShellEnvCache | undefined {
    if (!text) {
        return undefined;
    }
    try {
        const value = JSON.parse(text) as Partial<ShellEnvCache> | null;
        if (!value || value.version !== SHELL_ENV_CACHE_VERSION || value.shell !== shell
            || typeof value.path !== 'string' || splitPath(value.path).length === 0) {
            return undefined;
        }
        return { version: value.version, shell: value.shell, path: value.path, updatedAt: Number(value.updatedAt) || 0 };
    } catch {
        return undefined;
    }
}

export function serializeShellEnvCache(shell: string, path: string, now: number): string {
    const cache: ShellEnvCache = { version: SHELL_ENV_CACHE_VERSION, shell, path, updatedAt: now };
    return JSON.stringify(cache, undefined, 2) + '\n';
}

export function splitPath(path: string | undefined): string[] {
    return (path ?? '').split(':').map(entry => entry.trim()).filter(entry => entry.length > 0);
}

/**
 * `primary` in its order, then the entries of `secondary` it lacks (e.g. a virtualenv of the terminal Forge was
 * started from). Duplicates are dropped. Theia's fix-path replaced the inherited PATH; keeping extras is a superset.
 */
export function mergePath(primary: string | undefined, secondary: string | undefined): string {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const entry of [...splitPath(primary), ...splitPath(secondary)]) {
        if (!seen.has(entry)) {
            seen.add(entry);
            result.push(entry);
        }
    }
    return result.join(':');
}

/** Entries of `/etc/paths` or a file in `/etc/paths.d` (one folder per line, like `path_helper`). */
export function parsePathsFile(text: string): string[] {
    return text.split('\n').map(line => line.trim()).filter(line => line.length > 0 && !line.startsWith('#'));
}

/** User tool folders that login shells usually add, in the order a typical `.zprofile` / `.zshrc` puts them. */
export function wellKnownUserPathEntries(homeDir: string): string[] {
    const home = homeDir.replace(/\/+$/, '');
    return [
        '/opt/homebrew/bin',
        '/opt/homebrew/sbin',
        '/usr/local/bin',
        `${home}/.local/bin`,
        `${home}/bin`,
        `${home}/.cargo/bin`,
        `${home}/.volta/bin`,
        `${home}/.bun/bin`,
        `${home}/.deno/bin`,
        `${home}/go/bin`,
        `${home}/.yarn/bin`
    ];
}

export interface ProvisionalPathInput {
    readonly homeDir: string;
    /** Contents of `/etc/paths` (undefined if missing). */
    readonly etcPaths: string | undefined;
    /** Contents of the files in `/etc/paths.d`, sorted by file name like `path_helper` does. */
    readonly etcPathsD: readonly string[];
    readonly inheritedPath: string | undefined;
    readonly isDirectory: (path: string) => boolean;
}

/**
 * First launch without a cache: the user's tool folders that exist, then what `path_helper` builds for every login
 * shell, then the inherited PATH. Good enough for git / node from Homebrew until the backend has the real PATH.
 */
export function provisionalPath(input: ProvisionalPathInput): string {
    const user = wellKnownUserPathEntries(input.homeDir).filter(entry => input.isDirectory(entry));
    const system = [...parsePathsFile(input.etcPaths ?? ''), ...input.etcPathsD.flatMap(parsePathsFile)];
    return mergePath([...user, ...system].join(':'), input.inheritedPath);
}

/** The user's login shell, like the `default-shell` package: passwd entry, then $SHELL, then /bin/zsh. */
export function defaultShell(passwdShell: string | undefined, env: Readonly<Record<string, string | undefined>>): string {
    return passwdShell || env.SHELL || '/bin/zsh';
}
