/**
 * Parser of electron-builder's `latest-mac.yml` (a fixed, flat YAML shape; no YAML dependency):
 *
 *     version: 0.0.2
 *     files:
 *       - url: Forge-IDE-0.0.2-mac-arm64.zip
 *         sha512: <base64>
 *         size: 123456
 *         blockMapSize: 1234          # optional, ignored
 *     path: Forge-IDE-0.0.2-mac-arm64.zip
 *     sha512: <base64>
 *     releaseDate: '2026-12-08T10:00:00.000Z'
 *
 * Unknown keys are ignored; values may be plain, 'single' or "double" quoted.
 */

export interface UpdateFileInfo {
    /** File name (or URL relative to the release) of the asset. */
    readonly url: string;
    /** Base64 SHA-512 of the file. */
    readonly sha512: string;
    readonly size?: number;
}

export interface LatestMacInfo {
    readonly version: string;
    readonly files: readonly UpdateFileInfo[];
    readonly path?: string;
    readonly sha512?: string;
    readonly releaseDate?: string;
}

export class LatestMacYmlError extends Error {
    constructor(message: string) {
        super(`latest-mac.yml: ${message}`);
        this.name = 'LatestMacYmlError';
    }
}

function unquote(raw: string): string {
    const value = raw.trim();
    if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
        return value.slice(1, -1).replace(/''/g, "'");
    }
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
        return value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    // Drop a trailing comment of a plain scalar (`size: 12 # bytes`); base64 never contains " #".
    const comment = value.indexOf(' #');
    return comment >= 0 ? value.slice(0, comment).trim() : value;
}

/** `key: value` → [key, value]; undefined for a line of another shape. */
function keyValue(text: string): [string, string] | undefined {
    const match = /^([A-Za-z0-9_]+):(?:\s+(.*))?$/.exec(text);
    return match ? [match[1], match[2] ?? ''] : undefined;
}

function parseSize(raw: string, line: number): number {
    const value = unquote(raw);
    if (!/^\d+$/.test(value)) {
        throw new LatestMacYmlError(`line ${line}: size is not a number: ${value}`);
    }
    return Number(value);
}

export function parseLatestMacYml(text: string): LatestMacInfo {
    const top = new Map<string, string>();
    const files: Array<{ url?: string; sha512?: string; size?: number }> = [];
    let inFiles = false;
    let current: { url?: string; sha512?: string; size?: number } | undefined;

    const lines = text.replace(/^﻿/, '').split(/\r?\n/);
    lines.forEach((rawLine, index) => {
        const lineNo = index + 1;
        const withoutComment = /^\s*#/.test(rawLine) ? '' : rawLine;
        if (withoutComment.trim() === '' || withoutComment.trim() === '---') {
            return;
        }
        const indent = withoutComment.length - withoutComment.trimStart().length;
        const content = withoutComment.trim();
        if (indent === 0) {
            current = undefined;
            const pair = keyValue(content);
            if (!pair) {
                throw new LatestMacYmlError(`line ${lineNo}: unexpected "${content}"`);
            }
            inFiles = pair[0] === 'files';
            if (inFiles) {
                if (pair[1].trim() !== '' && pair[1].trim() !== '[]') {
                    throw new LatestMacYmlError(`line ${lineNo}: files must be a list`);
                }
                return;
            }
            top.set(pair[0], unquote(pair[1]));
            return;
        }
        if (!inFiles) {
            // A nested value of a key we don't know (electron-builder doesn't write any): ignore.
            return;
        }
        let entry = content;
        if (entry.startsWith('- ') || entry === '-') {
            current = {};
            files.push(current);
            entry = entry.slice(1).trim();
            if (entry === '') {
                return;
            }
        }
        if (!current) {
            throw new LatestMacYmlError(`line ${lineNo}: a files entry must start with "-"`);
        }
        const pair = keyValue(entry);
        if (!pair) {
            throw new LatestMacYmlError(`line ${lineNo}: unexpected "${entry}"`);
        }
        const [key, value] = pair;
        if (key === 'url') {
            current.url = unquote(value);
        } else if (key === 'sha512') {
            current.sha512 = unquote(value);
        } else if (key === 'size') {
            current.size = parseSize(value, lineNo);
        }
    });

    const version = top.get('version');
    if (!version) {
        throw new LatestMacYmlError('no version');
    }
    const parsedFiles: UpdateFileInfo[] = files.map((file, i) => {
        if (!file.url || !file.sha512) {
            throw new LatestMacYmlError(`files[${i}] needs url and sha512`);
        }
        return file.size === undefined ? { url: file.url, sha512: file.sha512 } : { url: file.url, sha512: file.sha512, size: file.size };
    });
    const path = top.get('path');
    const sha512 = top.get('sha512');
    // Old feeds have only the top-level path + sha512.
    if (parsedFiles.length === 0 && path && sha512) {
        parsedFiles.push({ url: path, sha512 });
    }
    if (parsedFiles.length === 0) {
        throw new LatestMacYmlError('no files');
    }
    const releaseDate = top.get('releaseDate');
    return {
        version,
        files: parsedFiles,
        ...(path ? { path } : {}),
        ...(sha512 ? { sha512 } : {}),
        ...(releaseDate ? { releaseDate } : {})
    };
}

/** Writes the same format (tests and the fake GitHub server). */
export function serializeLatestMacYml(info: LatestMacInfo): string {
    const lines = [`version: ${info.version}`, 'files:'];
    for (const file of info.files) {
        lines.push(`  - url: ${file.url}`, `    sha512: ${file.sha512}`);
        if (file.size !== undefined) {
            lines.push(`    size: ${file.size}`);
        }
    }
    if (info.path) {
        lines.push(`path: ${info.path}`);
    }
    if (info.sha512) {
        lines.push(`sha512: ${info.sha512}`);
    }
    if (info.releaseDate) {
        lines.push(`releaseDate: '${info.releaseDate}'`);
    }
    return lines.join('\n') + '\n';
}
