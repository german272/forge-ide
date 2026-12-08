/**
 * Pure detection of links in terminal output (no Theia imports): file paths with an optional
 * position (`path:line:col`, `path(line,col)`, `File "path", line N`, stack frames) and URLs.
 * Whether a detected path exists is decided by the caller (lazily, when the user hovers the line).
 */

/** A file reference found in a line of output. */
export interface FileLinkCandidate {
    /** Index of the first character of the link text in the line. */
    readonly start: number;
    /** Length of the link text (path plus position suffix). */
    readonly length: number;
    /** The path as printed (relative, absolute, `~/…` or Windows). */
    readonly path: string;
    /** 1-based line, if printed. */
    readonly line?: number;
    /** 1-based column, if printed. */
    readonly column?: number;
}

export interface UrlLinkCandidate {
    readonly start: number;
    readonly length: number;
    /** URL to open (`http://` added for bare `localhost:3000`). */
    readonly url: string;
}

/** Lines longer than this are only scanned up to this length (minified output, binary garbage). */
export const MAX_LINK_SCAN_LENGTH = 4096;
/** At most this many links per line and kind. */
export const MAX_LINKS_PER_LINE = 32;

/** Any `scheme://…` run: masked before looking for file paths (URLs are handled separately). */
const SCHEME_RUN = /\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"'`<>]*/g;

const WEB_URL = /\b(?:https?|ftp):\/\/[^\s"'`<>]+/g;
const BARE_LOCAL_URL = /(?<![\w./:@-])(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d{1,5}(?:\/[^\s"'`<>]*)?/g;

/** Characters that end a path token. */
const PATH_BODY = '[^\\s"\'`()\\[\\]{}<>|;,:*?=!&\\x00]+';
/**
 * Path token (optional drive letter) followed by an optional position:
 *   :line[:col]   (line[,col])   ", line N[, column M]   (python)
 */
const FILE_LINK = new RegExp(
    `((?:[A-Za-z]:(?=[\\\\/]))?${PATH_BODY})` +
    '(?:' +
    ':(\\d+)(?::(\\d+))?' +
    '|\\((\\d+)(?:,\\s?(\\d+))?\\)' +
    '|["\'],\\sline\\s(\\d+)(?:,\\s(?:column|col)\\s(\\d+))?' +
    ')?',
    'g'
);

/** A bare file name (no separator) must look like `name.ext` with a letter-led extension. */
const BARE_FILE_NAME = /^[\w@+~-][\w.@+~-]*\.[A-Za-z][\w-]*$/;

const CLOSING_BRACKETS: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' };

function scanPart(line: string): string {
    return line.length > MAX_LINK_SCAN_LENGTH ? line.slice(0, MAX_LINK_SCAN_LENGTH) : line;
}

/** Removes sentence punctuation and unbalanced closing brackets from the end of a URL. */
export function trimUrl(url: string): string {
    let result = url;
    for (;;) {
        const last = result.charAt(result.length - 1);
        if ('.,;:!?\'"'.includes(last)) {
            result = result.slice(0, -1);
            continue;
        }
        const open = CLOSING_BRACKETS[last];
        if (open !== undefined && count(result, open) < count(result, last)) {
            result = result.slice(0, -1);
            continue;
        }
        return result;
    }
}

function count(text: string, char: string): number {
    let n = 0;
    for (let i = 0; i < text.length; i++) {
        if (text[i] === char) {
            n++;
        }
    }
    return n;
}

/** http(s)/ftp URLs and bare `localhost:port` addresses. */
export function findUrlLinks(input: string): UrlLinkCandidate[] {
    const line = scanPart(input);
    const links: UrlLinkCandidate[] = [];
    for (const match of line.matchAll(WEB_URL)) {
        const url = trimUrl(match[0]);
        if (/^[a-z]+:\/\/[^/?#\s]+/i.test(url) && links.length < MAX_LINKS_PER_LINE) {
            links.push({ start: match.index, length: url.length, url });
        }
    }
    for (const match of line.matchAll(BARE_LOCAL_URL)) {
        const text = trimUrl(match[0]);
        const start = match.index;
        if (links.length < MAX_LINKS_PER_LINE && !links.some(link => start >= link.start && start < link.start + link.length)) {
            links.push({ start, length: text.length, url: `http://${text}` });
        }
    }
    return links.sort((a, b) => a.start - b.start);
}

function toPositive(text: string | undefined): number | undefined {
    if (text === undefined) {
        return undefined;
    }
    const value = parseInt(text, 10);
    return Number.isFinite(value) ? Math.max(1, value) : undefined;
}

/** Whether a path token is worth a link (a path with a separator or a `name.ext`). */
export function isPlausiblePath(path: string): boolean {
    if (path.length === 0 || path.length > 1024) {
        return false;
    }
    if (/^[./\\~]*$/.test(path) || path.startsWith('//') || path.startsWith('\\\\')) {
        return false;
    }
    if (/[/\\]/.test(path)) {
        // At least one segment with a letter: rejects `1/2`, `2024/01/02`, `10.0.0.1/24`.
        return /[A-Za-z_]/.test(path.replace(/^[A-Za-z]:/, ''));
    }
    return BARE_FILE_NAME.test(path);
}

/**
 * File references in a line. URLs (any `scheme://`, including `file://`) are skipped; they are
 * handled by the URL / file-URI providers.
 */
export function findFileLinks(input: string): FileLinkCandidate[] {
    const mask = (run: string) => ' '.repeat(run.length);
    const line = scanPart(input).replace(SCHEME_RUN, mask).replace(BARE_LOCAL_URL, mask);
    const links: FileLinkCandidate[] = [];
    for (const match of line.matchAll(FILE_LINK)) {
        if (links.length >= MAX_LINKS_PER_LINE) {
            break;
        }
        let path = match[1];
        const lineText = match[2] ?? match[4] ?? match[6];
        const columnText = match[3] ?? match[5] ?? match[7];
        let length = match[0].length;
        if (lineText === undefined) {
            // `see src/a.ts.` → drop sentence punctuation.
            const trimmed = path.replace(/\.+$/, '');
            length -= path.length - trimmed.length;
            path = trimmed;
        }
        if (!isPlausiblePath(path)) {
            continue;
        }
        links.push({ start: match.index, length, path, line: toPositive(lineText), column: toPositive(columnText) });
    }
    return links;
}

/** Whether a path is absolute (POSIX `/x`, Windows `C:\x` / `C:/x`). */
export function isAbsolutePath(path: string): boolean {
    return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path);
}

/** Collapses `.` / `..` / duplicate separators; output uses `/`. `..` never climbs above the root. */
export function normalizePath(path: string): string {
    const windows = /^[A-Za-z]:[\\/]/.test(path);
    const unified = windows ? path.replace(/\\/g, '/') : path;
    const root = windows ? unified.slice(0, 3) : unified.startsWith('/') ? '/' : '';
    const segments: string[] = [];
    for (const segment of unified.slice(root.length).split('/')) {
        if (segment === '' || segment === '.') {
            continue;
        }
        if (segment === '..') {
            if (segments.length > 0 && segments[segments.length - 1] !== '..') {
                segments.pop();
            } else if (!root) {
                segments.push('..');
            }
            continue;
        }
        segments.push(segment);
    }
    const joined = root + segments.join('/');
    return joined || (root ? root : '.');
}

/**
 * Absolute path of a printed path: relative paths are resolved against `cwd`, `~` against `home`.
 * Undefined when it cannot be resolved (relative without cwd, `~` without home, UNC paths).
 */
export function resolveLinkPath(path: string, cwd: string | undefined, home?: string): string | undefined {
    if (path.startsWith('\\\\') || path.startsWith('//')) {
        return undefined;
    }
    if (path === '~' || path.startsWith('~/') || path.startsWith('~\\')) {
        return home ? normalizePath(`${home}/${path.slice(1)}`) : undefined;
    }
    if (isAbsolutePath(path)) {
        return normalizePath(path);
    }
    if (!cwd || !isAbsolutePath(cwd)) {
        return undefined;
    }
    const relative = /^[A-Za-z]:[\\/]/.test(cwd) ? path.replace(/\\/g, '/') : path;
    return normalizePath(`${cwd}/${relative}`);
}
