import type { GitFileDiff, GitHunk } from './git-protocol.js';

/**
 * `git diff -U0` parsing and partial patches (partial commits of selected hunks). Pure.
 */

/** A hunk with what a patch needs besides the DTO: "\ No newline at end of file" markers. */
export interface ParsedHunk extends GitHunk {
    /** The last removed line has no line terminator in the base. */
    readonly oldNoEol: boolean;
    /** The last added line has no line terminator in the working tree file. */
    readonly newNoEol: boolean;
}

export interface ParsedFileDiff {
    /** Path in the base (undefined for a new file). */
    readonly oldPath: string | undefined;
    /** Path in the working tree (undefined for a deleted file). */
    readonly newPath: string | undefined;
    readonly binary: boolean;
    readonly newFile: boolean;
    readonly deletedFile: boolean;
    readonly hunks: readonly ParsedHunk[];
}

/** 32-bit FNV-1a, as 8 hex digits (ids only, not security). */
export function fnv1a(text: string, seed: number = 0x811c9dc5): string {
    let hash = seed >>> 0;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
}

export function hunkId(hunk: Omit<GitHunk, 'id'> & { readonly oldNoEol?: boolean; readonly newNoEol?: boolean }): string {
    const text = `${hunk.oldText.join('\n')}\u0000${hunk.newText.join('\n')}\u0000${hunk.oldNoEol ? 1 : 0}${hunk.newNoEol ? 1 : 0}`;
    return `${hunk.oldStart},${hunk.oldLines},${hunk.newStart},${hunk.newLines}:${fnv1a(text)}${fnv1a(text, 0x01234567)}`;
}

/** Unquotes a C-quoted git path ("\"a\\tb\"") — git quotes names with special characters. */
export function unquoteGitPath(value: string): string {
    if (!value.startsWith('"') || !value.endsWith('"') || value.length < 2) {
        return value;
    }
    const body = value.substring(1, value.length - 1);
    const bytes: number[] = [];
    const encoder = new TextEncoder();
    for (let i = 0; i < body.length; i++) {
        const ch = body.charAt(i);
        if (ch !== '\\') {
            bytes.push(...encoder.encode(ch));
            continue;
        }
        const next = body.charAt(++i);
        if (/[0-7]/.test(next)) {
            const octal = body.substring(i, i + 3);
            bytes.push(parseInt(octal, 8));
            i += 2;
            continue;
        }
        const escapes: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
        bytes.push(escapes[next] ?? next.charCodeAt(0));
    }
    return new TextDecoder().decode(new Uint8Array(bytes));
}

/** C-quotes a path for a patch header when git would (control characters, quotes, backslashes). */
export function quoteGitPath(value: string): string {
    // eslint-disable-next-line no-control-regex
    if (!/[\u0000-\u001f"\\\u007f]/.test(value)) {
        return value;
    }
    let result = '"';
    for (const ch of value) {
        const code = ch.charCodeAt(0);
        if (ch === '"' || ch === '\\') {
            result += `\\${ch}`;
        } else if (ch === '\n') {
            result += '\\n';
        } else if (ch === '\t') {
            result += '\\t';
        } else if (code < 0x20 || code === 0x7f) {
            result += `\\${code.toString(8).padStart(3, '0')}`;
        } else {
            result += ch;
        }
    }
    return `${result}"`;
}

function stripPrefix(name: string): string | undefined {
    if (name === '/dev/null') {
        return undefined;
    }
    const unquoted = unquoteGitPath(name.replace(/\t$/, ''));
    return unquoted.startsWith('a/') || unquoted.startsWith('b/') ? unquoted.substring(2) : unquoted;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Parses `git diff` output (any context size, normally -U0) into per-file diffs. */
export function parseUnifiedDiff(output: string): ParsedFileDiff[] {
    const files: ParsedFileDiff[] = [];
    const lines = output.split('\n');
    if (lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop();
    }
    interface MutableHunk {
        oldStart: number; oldLines: number; newStart: number; newLines: number;
        oldText: string[]; newText: string[]; oldNoEol: boolean; newNoEol: boolean; last: '-' | '+' | ' ' | undefined;
    }
    interface MutableFile {
        oldPath: string | undefined; newPath: string | undefined; binary: boolean; newFile: boolean; deletedFile: boolean; hunks: MutableHunk[];
        gitPaths: string | undefined;
    }
    let file: MutableFile | undefined;
    let hunk: MutableHunk | undefined;
    const finish = (): void => {
        if (!file) {
            return;
        }
        if (file.oldPath === undefined && file.newPath === undefined && file.gitPaths !== undefined) {
            // "diff --git a/x b/x" without ---/+++ (binary, mode-only): both names are the same.
            const half = parseGitHeaderPaths(file.gitPaths);
            file.oldPath = file.newFile ? undefined : half;
            file.newPath = file.deletedFile ? undefined : half;
        }
        files.push({
            oldPath: file.oldPath,
            newPath: file.newPath,
            binary: file.binary,
            newFile: file.newFile,
            deletedFile: file.deletedFile,
            hunks: file.hunks.map(h => {
                const base = { oldStart: h.oldStart, oldLines: h.oldLines, newStart: h.newStart, newLines: h.newLines, oldText: h.oldText, newText: h.newText, oldNoEol: h.oldNoEol, newNoEol: h.newNoEol };
                return { id: hunkId(base), ...base };
            })
        });
        file = undefined;
        hunk = undefined;
    };
    for (const line of lines) {
        if (line.startsWith('diff --git ')) {
            finish();
            file = { oldPath: undefined, newPath: undefined, binary: false, newFile: false, deletedFile: false, hunks: [], gitPaths: line.substring('diff --git '.length) };
            continue;
        }
        if (!file) {
            continue;
        }
        const header = HUNK_HEADER.exec(line);
        if (header) {
            hunk = {
                oldStart: Number(header[1]), oldLines: header[2] === undefined ? 1 : Number(header[2]),
                newStart: Number(header[3]), newLines: header[4] === undefined ? 1 : Number(header[4]),
                oldText: [], newText: [], oldNoEol: false, newNoEol: false, last: undefined
            };
            file.hunks.push(hunk);
            continue;
        }
        if (hunk) {
            const kind = line.charAt(0);
            if (kind === '-') {
                hunk.oldText.push(line.substring(1));
                hunk.last = '-';
                continue;
            }
            if (kind === '+') {
                hunk.newText.push(line.substring(1));
                hunk.last = '+';
                continue;
            }
            if (kind === ' ') {
                hunk.last = ' ';
                continue;
            }
            if (kind === '\\') {
                if (hunk.last === '-') {
                    hunk.oldNoEol = true;
                } else if (hunk.last === '+') {
                    hunk.newNoEol = true;
                }
                continue;
            }
            hunk = undefined;
        }
        if (line.startsWith('--- ')) {
            file.oldPath = stripPrefix(line.substring(4));
        } else if (line.startsWith('+++ ')) {
            file.newPath = stripPrefix(line.substring(4));
        } else if (line.startsWith('new file mode')) {
            file.newFile = true;
        } else if (line.startsWith('deleted file mode')) {
            file.deletedFile = true;
        } else if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
            file.binary = true;
        }
    }
    finish();
    return files;
}

/** "a/x b/x" (same name on both sides) → "x"; quoted names supported. */
function parseGitHeaderPaths(value: string): string | undefined {
    if (value.startsWith('"')) {
        const end = value.indexOf('" ', 1);
        return end > 0 ? stripPrefix(value.substring(0, end + 1)) : undefined;
    }
    // Both halves are equal: "a/<name> b/<name>", so the split is in the middle.
    const middle = (value.length - 1) / 2;
    if (Number.isInteger(middle) && value.charAt(middle) === ' ') {
        return stripPrefix(value.substring(0, middle));
    }
    return stripPrefix(value.split(' ')[0]);
}

/** The DTO without the patch-only fields. */
export function toGitHunk(hunk: ParsedHunk): GitHunk {
    return { id: hunk.id, oldStart: hunk.oldStart, oldLines: hunk.oldLines, newStart: hunk.newStart, newLines: hunk.newLines, oldText: hunk.oldText, newText: hunk.newText };
}

export function toGitFileDiff(repo: string, path: string, diff: ParsedFileDiff | undefined): GitFileDiff {
    if (!diff) {
        return { repo, path, binary: false, hunks: [] };
    }
    return { repo, path, binary: diff.binary, hunks: diff.binary ? [] : diff.hunks.map(toGitHunk) };
}

/** Hunks of a file that is not in the base at all (untracked): one hunk adding every line. */
export function newFileHunks(text: string): ParsedHunk[] {
    if (text.length === 0) {
        return [];
    }
    const newNoEol = !text.endsWith('\n');
    const newText = text.split('\n');
    if (!newNoEol) {
        newText.pop();
    }
    const base = { oldStart: 0, oldLines: 0, newStart: 1, newLines: newText.length, oldText: [], newText, oldNoEol: false, newNoEol };
    return [{ id: hunkId(base), ...base }];
}

/** Checks the requested hunk ids against the current hunks; returns the ids that no longer exist. */
export function findStaleHunks(hunks: readonly GitHunk[], selectedIds: readonly string[]): string[] {
    const known = new Set(hunks.map(h => h.id));
    return selectedIds.filter(id => !known.has(id));
}

/**
 * A patch applying only the selected hunks to the base (`git apply --cached --unidiff-zero`). Hunks keep
 * their base positions; `newStart` is recomputed from the hunks actually included (skipped hunks do not
 * shift the lines). Returns undefined when nothing is selected.
 */
export function buildPartialPatch(path: string, hunks: readonly ParsedHunk[], selectedIds: ReadonlySet<string> | readonly string[]): string | undefined {
    const selected = selectedIds instanceof Set ? selectedIds : new Set(selectedIds as readonly string[]);
    const chosen = hunks.filter(h => selected.has(h.id)).sort((a, b) => a.oldStart - b.oldStart);
    if (chosen.length === 0) {
        return undefined;
    }
    const name = quoteGitPath(`a/${path}`);
    const newName = quoteGitPath(`b/${path}`);
    let patch = `diff --git ${name} ${newName}\n--- ${name}\n+++ ${newName}\n`;
    let delta = 0;
    for (const hunk of chosen) {
        let newStart: number;
        if (hunk.oldLines === 0) {
            newStart = hunk.oldStart + delta + 1;
        } else if (hunk.newLines === 0) {
            newStart = hunk.oldStart + delta - 1;
        } else {
            newStart = hunk.oldStart + delta;
        }
        patch += `@@ -${hunk.oldStart},${hunk.oldLines} +${newStart},${hunk.newLines} @@\n`;
        for (const line of hunk.oldText) {
            patch += `-${line}\n`;
        }
        if (hunk.oldNoEol && hunk.oldText.length > 0) {
            patch += '\\ No newline at end of file\n';
        }
        for (const line of hunk.newText) {
            patch += `+${line}\n`;
        }
        if (hunk.newNoEol && hunk.newText.length > 0) {
            patch += '\\ No newline at end of file\n';
        }
        delta += hunk.newLines - hunk.oldLines;
    }
    return patch;
}

/** Lines added by the hunks (1-based line numbers in the working tree file), for the TODO check. */
export function addedLines(hunks: readonly GitHunk[]): { line: number; text: string }[] {
    const result: { line: number; text: string }[] = [];
    for (const hunk of hunks) {
        hunk.newText.forEach((text, index) => result.push({ line: hunk.newStart + index, text }));
    }
    return result;
}
