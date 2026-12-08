import type { ShellProfile } from './terminal-protocol.js';

/**
 * Shell profile detection (pure: the file system is reached through `exists`).
 * Default shell: `$SHELL` on macOS / Linux, PowerShell 7 → Windows PowerShell → cmd on Windows.
 */

export type ShellKind = 'zsh' | 'bash' | 'fish' | 'pwsh' | 'powershell' | 'cmd' | 'git-bash' | 'wsl' | 'sh' | 'other';

export type ProfilePlatform = 'darwin' | 'linux' | 'win32';

export interface ProfileEnvironment {
    readonly platform: ProfilePlatform;
    readonly env: Readonly<Record<string, string | undefined>>;
    /** Lines of /etc/shells (empty on Windows or when missing). */
    readonly etcShells: readonly string[];
    /** True when an executable file exists at the absolute path. */
    readonly exists: (path: string) => boolean;
}

function baseName(path: string): string {
    const name = path.split(/[\\/]/).pop() ?? path;
    return name.toLowerCase().replace(/\.exe$/, '');
}

/** Kind of a shell by its executable path. */
export function shellKindOf(path: string): ShellKind {
    const name = baseName(path);
    switch (name) {
        case 'zsh':
        case 'fish':
        case 'pwsh':
        case 'powershell':
        case 'cmd':
        case 'wsl':
        case 'sh':
            return name;
        case 'bash':
            return /[\\/]git[\\/](usr[\\/])?bin[\\/]bash(\.exe)?$/i.test(path) ? 'git-bash' : 'bash';
        default:
            return name.startsWith('pwsh') ? 'pwsh' : 'other';
    }
}

const LABELS: Record<ShellKind, string> = {
    zsh: 'zsh',
    bash: 'bash',
    fish: 'fish',
    pwsh: 'PowerShell',
    powershell: 'Windows PowerShell',
    cmd: 'Command Prompt',
    'git-bash': 'Git Bash',
    wsl: 'WSL',
    sh: 'sh',
    other: 'shell'
};

/** Shell kinds that have Forge shell integration scripts. */
export function hasShellIntegration(kind: ShellKind): boolean {
    return kind === 'zsh' || kind === 'bash' || kind === 'git-bash' || kind === 'fish';
}

/** Arguments a profile starts with: login shells on macOS (like Terminal.app), Git Bash as a login shell. */
export function defaultShellArgs(kind: ShellKind, platform: ProfilePlatform): string[] {
    switch (kind) {
        case 'git-bash':
            return ['--login', '-i'];
        case 'pwsh':
        case 'powershell':
            return ['-NoLogo'];
        case 'zsh':
        case 'bash':
        case 'fish':
        case 'sh':
            return platform === 'darwin' ? ['-l'] : [];
        default:
            return [];
    }
}

const UNIX_DIRS = ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin', '/home/linuxbrew/.linuxbrew/bin', '/snap/bin'];
const UNIX_KINDS: readonly ShellKind[] = ['zsh', 'bash', 'fish', 'pwsh'];

function windowsCandidates(env: ProfileEnvironment['env']): Array<[ShellKind, string[]]> {
    const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? 'C:\\Windows';
    const programFiles = env.ProgramFiles ?? env.PROGRAMFILES ?? 'C:\\Program Files';
    const programFilesX86 = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
    const localAppData = env.LOCALAPPDATA;
    return [
        ['pwsh', [
            `${programFiles}\\PowerShell\\7\\pwsh.exe`,
            `${programFiles}\\PowerShell\\7-preview\\pwsh.exe`,
            ...(localAppData ? [`${localAppData}\\Microsoft\\WindowsApps\\pwsh.exe`] : [])
        ]],
        ['powershell', [`${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`]],
        ['cmd', [env.ComSpec ?? env.COMSPEC ?? `${systemRoot}\\System32\\cmd.exe`]],
        ['git-bash', [
            `${programFiles}\\Git\\bin\\bash.exe`,
            `${programFilesX86}\\Git\\bin\\bash.exe`,
            ...(localAppData ? [`${localAppData}\\Programs\\Git\\bin\\bash.exe`] : [])
        ]],
        ['wsl', [`${systemRoot}\\System32\\wsl.exe`]]
    ];
}

function profile(kind: ShellKind, path: string, platform: ProfilePlatform): Omit<ShellProfile, 'isDefault'> {
    return { id: kind, label: LABELS[kind], path, args: defaultShellArgs(kind, platform) };
}

/**
 * Lists the installed shells, the default one first and marked `isDefault`. One profile per kind;
 * the id is the kind (`zsh`, `bash`, `fish`, `pwsh`, `powershell`, `cmd`, `git-bash`, `wsl`), or `default`
 * when `$SHELL` is something else (e.g. nu, xonsh).
 */
export function detectProfiles(environment: ProfileEnvironment): ShellProfile[] {
    const { platform, env, exists } = environment;
    const found = new Map<ShellKind | 'default', Omit<ShellProfile, 'isDefault'>>();

    if (platform === 'win32') {
        for (const [kind, candidates] of windowsCandidates(env)) {
            const path = candidates.find(candidate => exists(candidate));
            if (path) {
                found.set(kind, profile(kind, path, platform));
            }
        }
        const defaultKind = (['pwsh', 'powershell', 'cmd'] as const).find(kind => found.has(kind));
        if (!defaultKind) {
            found.set('cmd', profile('cmd', env.ComSpec ?? 'cmd.exe', platform));
        }
        return withDefault(found, defaultKind ?? 'cmd');
    }

    const userShell = env.SHELL && env.SHELL.startsWith('/') ? env.SHELL : undefined;
    let defaultKey: ShellKind | 'default' | undefined;
    if (userShell) {
        const kind = shellKindOf(userShell);
        if (kind === 'other' || kind === 'sh' || kind === 'git-bash') {
            found.set('default', { id: 'default', label: baseName(userShell), path: userShell, args: platform === 'darwin' ? ['-l'] : [] });
            defaultKey = 'default';
        } else {
            found.set(kind, profile(kind, userShell, platform));
            defaultKey = kind;
        }
    }
    const etcShells = environment.etcShells
        .map(line => line.trim())
        .filter(line => line.startsWith('/'));
    for (const kind of UNIX_KINDS) {
        if (found.has(kind)) {
            continue;
        }
        const fromEtc = etcShells.filter(path => shellKindOf(path) === kind);
        const candidates = [...fromEtc, ...UNIX_DIRS.map(dir => `${dir}/${kind}`)];
        const path = candidates.find(candidate => exists(candidate));
        if (path) {
            found.set(kind, profile(kind, path, platform));
        }
    }
    if (!defaultKey) {
        defaultKey = (['zsh', 'bash'] as const).find(kind => found.has(kind));
        if (!defaultKey) {
            found.set('default', { id: 'default', label: 'sh', path: '/bin/sh', args: [] });
            defaultKey = 'default';
        }
    }
    return withDefault(found, defaultKey);
}

function withDefault(found: Map<string, Omit<ShellProfile, 'isDefault'>>, defaultKey: string): ShellProfile[] {
    const result: ShellProfile[] = [];
    const first = found.get(defaultKey);
    if (first) {
        result.push({ ...first, isDefault: true });
    }
    for (const [key, value] of found) {
        if (key !== defaultKey) {
            result.push({ ...value, isDefault: false });
        }
    }
    return result;
}

/**
 * The profile for a SpawnOptions.profile value: a profile id, or an absolute shell path (a profile is made
 * for it); the default profile when the value is undefined or unknown.
 */
export function resolveProfile(profiles: readonly ShellProfile[], id: string | undefined, platform: ProfilePlatform): ShellProfile | undefined {
    if (id !== undefined) {
        const byId = profiles.find(candidate => candidate.id === id) ?? profiles.find(candidate => candidate.path === id);
        if (byId) {
            return byId;
        }
        if (/^(\/|[A-Za-z]:[\\/])/.test(id)) {
            const kind = shellKindOf(id);
            return { id, label: kind === 'other' ? baseName(id) : LABELS[kind], path: id, args: defaultShellArgs(kind, platform), isDefault: false };
        }
    }
    return profiles.find(candidate => candidate.isDefault);
}
