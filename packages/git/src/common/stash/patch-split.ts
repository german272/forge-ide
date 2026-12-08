/**
 * Git patches of the Shelf (stage 6, owner: Stash/Shelf): split a `git diff --binary --full-index` patch
 * into per-file parts (to unshelve selected files and to drop applied ones), and apply one file's text
 * hunks to its old content in memory (the «after» side of the shelf diff viewer).
 *
 * Pure functions, no Node / Theia imports. Patches are handled as "binary strings" (every char = one byte,
 * i.e. latin1-decoded) so splitting and re-joining is lossless for any encoding; `decodePath` turns the
 * raw path bytes into the real path (the backend passes latin1 → UTF-8).
 */

export type PatchFileStatus = 'added' | 'deleted' | 'modified' | 'renamed' | 'copied';

export interface PatchFile {
    /** Repository-relative path: the new path, or the old one for a deletion. */
    readonly path: string;
    /** undefined for an added file. */
    readonly oldPath?: string;
    /** undefined for a deleted file. */
    readonly newPath?: string;
    readonly status: PatchFileStatus;
    readonly binary: boolean;
    /** Blob ids of the `index` line (full with --full-index); undefined / all zeros for a missing side. */
    readonly oldOid?: string;
    readonly newOid?: string;
    /** This file's part of the patch, from its `diff --git` line up to the next one (newline-terminated). */
    readonly text: string;
}

export interface PatchHunkLine {
    readonly kind: ' ' | '-' | '+';
    /** Line content including its terminator ('\n', or none for «\ No newline at end of file»). */
    readonly text: string;
}

export interface PatchHunk {
    readonly oldStart: number;
    readonly oldCount: number;
    readonly newStart: number;
    readonly newCount: number;
    readonly lines: readonly PatchHunkLine[];
}

const DIFF_HEADER = 'diff --git ';
const NULL_OID = /^0+$/;

/** Unquotes a C-style quoted path of git ("a/t\303\244st\tx" → bytes as chars); unquoted text is returned as is. */
export function unquotePath(raw: string): string {
    if (!raw.startsWith('"') || !raw.endsWith('"') || raw.length < 2) {
        return raw;
    }
    const body = raw.substring(1, raw.length - 1);
    let out = '';
    for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        if (ch !== '\\' || i + 1 >= body.length) {
            out += ch;
            continue;
        }
        const next = body[++i];
        if (next >= '0' && next <= '7') {
            let digits = next;
            while (digits.length < 3 && i + 1 < body.length && body[i + 1] >= '0' && body[i + 1] <= '7') {
                digits += body[++i];
            }
            out += String.fromCharCode(parseInt(digits, 8) & 0xff);
            continue;
        }
        const escapes: Record<string, string> = { a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', '"': '"', '\\': '\\' };
        out += escapes[next] ?? next;
    }
    return out;
}

/** Reads one (possibly quoted) path token at `start`; returns it raw-unquoted and the index after it. */
function readToken(text: string, start: number): { value: string; end: number } | undefined {
    if (text[start] === '"') {
        for (let i = start + 1; i < text.length; i++) {
            if (text[i] === '\\') {
                i++;
            } else if (text[i] === '"') {
                return { value: unquotePath(text.substring(start, i + 1)), end: i + 1 };
            }
        }
        return undefined;
    }
    return undefined;
}

/** The two paths of `diff --git a/x b/y` (prefixes removed). Unquoted names with spaces: a/P b/P is split in the middle. */
export function parseDiffHeaderPaths(header: string): { readonly a?: string; readonly b?: string } {
    const rest = header.startsWith(DIFF_HEADER) ? header.substring(DIFF_HEADER.length) : header;
    const strip = (value: string, prefix: string): string => value.startsWith(prefix) ? value.substring(prefix.length) : value;
    if (rest.startsWith('"')) {
        const first = readToken(rest, 0);
        if (!first) {
            return {};
        }
        const tail = rest.substring(first.end + 1);
        const second = tail.startsWith('"') ? readToken(tail, 0)?.value : tail;
        return { a: strip(first.value, 'a/'), b: second !== undefined ? strip(second, 'b/') : undefined };
    }
    const quotedSecond = rest.indexOf(' "b/');
    if (quotedSecond >= 0) {
        const second = readToken(rest, quotedSecond + 1);
        return { a: strip(rest.substring(0, quotedSecond), 'a/'), b: second ? strip(second.value, 'b/') : undefined };
    }
    // Same path on both sides (no renames): "a/P b/P", length 5 + 2 * |P|.
    if ((rest.length - 5) % 2 === 0) {
        const length = (rest.length - 5) / 2;
        const a = rest.substring(2, 2 + length);
        const b = rest.substring(5 + length);
        if (rest.startsWith('a/') && rest.substring(2 + length, 5 + length) === ' b/' && a === b) {
            return { a, b };
        }
    }
    const split = rest.indexOf(' b/');
    return split >= 0 ? { a: strip(rest.substring(0, split), 'a/'), b: rest.substring(split + 3) } : {};
}

function fileLinePath(line: string, prefix: string): string | null | undefined {
    // "--- a/path", "+++ b/path", "--- /dev/null"; a trailing tab may follow names with spaces.
    let value = line.substring(4);
    if (value.startsWith('"')) {
        value = readToken(value, 0)?.value ?? value;
    } else if (value.endsWith('\t')) {
        value = value.substring(0, value.length - 1);
    }
    if (value === '/dev/null') {
        return null;
    }
    return value.startsWith(prefix) ? value.substring(prefix.length) : value;
}

/** Splits a multi-file git patch into its files (text before the first `diff --git` is ignored). */
export function splitPatch(patch: string, decodePath: (raw: string) => string = raw => raw): PatchFile[] {
    const starts: number[] = [];
    if (patch.startsWith(DIFF_HEADER)) {
        starts.push(0);
    }
    let search = 0;
    for (;;) {
        const found = patch.indexOf(`\n${DIFF_HEADER}`, search);
        if (found < 0) {
            break;
        }
        starts.push(found + 1);
        search = found + 1;
    }
    const files: PatchFile[] = [];
    for (let i = 0; i < starts.length; i++) {
        const text = patch.substring(starts[i], i + 1 < starts.length ? starts[i + 1] : patch.length);
        const file = parseFilePart(text, decodePath);
        if (file) {
            files.push(file);
        }
    }
    return files;
}

function parseFilePart(text: string, decodePath: (raw: string) => string): PatchFile | undefined {
    const lines = text.split('\n');
    const header = parseDiffHeaderPaths(lines[0]);
    let oldPath: string | null | undefined = header.a;
    let newPath: string | null | undefined = header.b;
    let added = false;
    let deleted = false;
    let renamed = false;
    let copied = false;
    let binary = false;
    let oldOid: string | undefined;
    let newOid: string | undefined;
    for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (line.startsWith('@@') || line.startsWith(DIFF_HEADER)) {
            break;
        }
        if (line === 'GIT binary patch' || (line.startsWith('Binary files ') && line.endsWith(' differ'))) {
            binary = true;
            break;
        }
        if (line.startsWith('new file mode')) {
            added = true;
        } else if (line.startsWith('deleted file mode')) {
            deleted = true;
        } else if (line.startsWith('rename from ')) {
            renamed = true;
            oldPath = unquotePath(line.substring('rename from '.length));
        } else if (line.startsWith('rename to ')) {
            renamed = true;
            newPath = unquotePath(line.substring('rename to '.length));
        } else if (line.startsWith('copy from ')) {
            copied = true;
            oldPath = unquotePath(line.substring('copy from '.length));
        } else if (line.startsWith('copy to ')) {
            copied = true;
            newPath = unquotePath(line.substring('copy to '.length));
        } else if (line.startsWith('index ')) {
            const match = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/i.exec(line);
            if (match) {
                oldOid = NULL_OID.test(match[1]) ? undefined : match[1];
                newOid = NULL_OID.test(match[2]) ? undefined : match[2];
            }
        } else if (line.startsWith('--- ')) {
            oldPath = fileLinePath(line, 'a/');
        } else if (line.startsWith('+++ ')) {
            newPath = fileLinePath(line, 'b/');
        }
    }
    if (added) {
        oldPath = null;
    }
    if (deleted) {
        newPath = null;
    }
    const oldDecoded = oldPath ? decodePath(oldPath) : undefined;
    const newDecoded = newPath ? decodePath(newPath) : undefined;
    const path = newDecoded ?? oldDecoded;
    if (path === undefined) {
        return undefined;
    }
    const status: PatchFileStatus = added || oldDecoded === undefined ? 'added'
        : deleted || newDecoded === undefined ? 'deleted'
            : renamed ? 'renamed' : copied ? 'copied' : 'modified';
    return {
        path,
        oldPath: status === 'added' ? undefined : oldDecoded,
        newPath: status === 'deleted' ? undefined : newDecoded,
        status,
        binary,
        oldOid: status === 'added' ? undefined : oldOid,
        newOid: status === 'deleted' ? undefined : newOid,
        text
    };
}

/** The patch of the given files (concatenated parts, newline-terminated). */
export function joinPatch(files: readonly PatchFile[]): string {
    return files.map(file => file.text.endsWith('\n') ? file.text : `${file.text}\n`).join('');
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Text hunks of one file's patch part (none for binary parts). */
export function parseHunks(fileText: string): PatchHunk[] {
    const lines = fileText.split('\n');
    const hunks: PatchHunk[] = [];
    let i = 0;
    while (i < lines.length) {
        const match = HUNK_HEADER.exec(lines[i]);
        i++;
        if (!match) {
            continue;
        }
        const oldStart = Number(match[1]);
        const oldCount = match[2] === undefined ? 1 : Number(match[2]);
        const newStart = Number(match[3]);
        const newCount = match[4] === undefined ? 1 : Number(match[4]);
        let oldLeft = oldCount;
        let newLeft = newCount;
        const hunkLines: PatchHunkLine[] = [];
        while (i < lines.length && (oldLeft > 0 || newLeft > 0)) {
            const line = lines[i];
            const kind = line.length === 0 ? ' ' : line[0];
            if (kind === '\\') {
                i++;
                continue;
            }
            if (kind !== ' ' && kind !== '-' && kind !== '+') {
                break;
            }
            const noNewline = lines[i + 1]?.startsWith('\\') ?? false;
            hunkLines.push({ kind, text: line.substring(1) + (noNewline ? '' : '\n') });
            if (kind !== '+') {
                oldLeft--;
            }
            if (kind !== '-') {
                newLeft--;
            }
            i++;
        }
        // A trailing «\ No newline at end of file» of the last line.
        if (i < lines.length && lines[i].startsWith('\\')) {
            i++;
        }
        hunks.push({ oldStart, oldCount, newStart, newCount, lines: hunkLines });
    }
    return hunks;
}

/** Lines with their terminators ("a\nb" → ["a\n", "b"]). */
export function splitLinesKeepEnds(text: string): string[] {
    const lines: string[] = [];
    let start = 0;
    for (;;) {
        const end = text.indexOf('\n', start);
        if (end < 0) {
            if (start < text.length) {
                lines.push(text.substring(start));
            }
            return lines;
        }
        lines.push(text.substring(start, end + 1));
        start = end + 1;
    }
}

/**
 * Applies one file's text hunks to its old content. undefined when the content does not match the
 * patch (context or removed lines differ) or the part is binary.
 */
export function applyFilePatch(before: string, file: Pick<PatchFile, 'text' | 'binary'>): string | undefined {
    if (file.binary) {
        return undefined;
    }
    const source = splitLinesKeepEnds(before);
    const out: string[] = [];
    let pos = 0;
    for (const hunk of parseHunks(file.text)) {
        const start = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
        if (start < pos || start > source.length) {
            return undefined;
        }
        for (; pos < start; pos++) {
            out.push(source[pos]);
        }
        for (const line of hunk.lines) {
            if (line.kind === '+') {
                out.push(line.text);
                continue;
            }
            if (source[pos] !== line.text) {
                return undefined;
            }
            if (line.kind === ' ') {
                out.push(line.text);
            }
            pos++;
        }
    }
    for (; pos < source.length; pos++) {
        out.push(source[pos]);
    }
    return out.join('');
}
