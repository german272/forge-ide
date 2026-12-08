/** Pure shell quoting of paths dropped into a terminal (no Theia imports, unit-tested). */

export type ShellQuoteKind = 'posix' | 'powershell' | 'cmd';

/** Characters that never need quoting in any of the supported shells. */
const SAFE_PATH = /^[A-Za-z0-9_\-.,/+@%:=]+$/;
const SAFE_WINDOWS_PATH = /^[A-Za-z0-9_\-.,/+@:\\]+$/;

/** Quoting style for a shell executable / profile name; Windows defaults to PowerShell. */
export function shellQuoteKind(shell: string | undefined, windows: boolean): ShellQuoteKind {
    const name = (shell ?? '').replace(/\\/g, '/').split('/').pop()!.toLowerCase().replace(/\.exe$/, '');
    if (name === 'cmd') {
        return 'cmd';
    }
    if (name === 'pwsh' || name === 'powershell') {
        return 'powershell';
    }
    if (windows && !['bash', 'sh', 'zsh', 'fish', 'wsl', 'git-bash'].includes(name)) {
        return 'powershell';
    }
    return 'posix';
}

/** Quotes one path so that the shell sees it as a single word, unchanged. */
export function quoteShellPath(path: string, kind: ShellQuoteKind): string {
    switch (kind) {
        case 'cmd':
            // Windows paths cannot contain '"'; quoting protects spaces and & ( ) ^ etc.
            return SAFE_WINDOWS_PATH.test(path) ? path : `"${path}"`;
        case 'powershell':
            return SAFE_WINDOWS_PATH.test(path) ? path : `'${path.replace(/'/g, "''")}'`;
        default:
            return SAFE_PATH.test(path) ? path : `'${path.replace(/'/g, "'\\''")}'`;
    }
}

/** Text inserted for dropped paths: quoted, separated and followed by a space. */
export function dropText(paths: readonly string[], kind: ShellQuoteKind): string {
    const words = paths.filter(path => path.length > 0).map(path => quoteShellPath(path, kind));
    return words.length > 0 ? words.join(' ') + ' ' : '';
}
