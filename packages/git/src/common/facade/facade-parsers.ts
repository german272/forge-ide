import type { Branch, Commit, CommitShortStat, Status } from './git-api.js';
import { RefType } from './git-api.js';
import { statusOfDiffLetter } from './status-mapping.js';

/** Pure parsers of the git output the facade reads itself (refs, log, diffs, config, objects). */

// ---------------------------------------------------------------------------------------------------------
// Refs

/**
 * `git for-each-ref` format of parseRefs: NUL-separated fields, one ref per line. `%(*objectname)` is the
 * commit an annotated tag points to.
 */
export const FACADE_REF_FORMAT = '%(refname)%00%(objectname)%00%(*objectname)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(symref)';

/** "origin/feature/x" → { remote: 'origin', name: 'feature/x' }, preferring the longest known remote name. */
export function splitRemoteRef(shortName: string, remoteNames: readonly string[]): { remote: string; name: string } {
    let best: string | undefined;
    for (const remote of remoteNames) {
        if (shortName.startsWith(`${remote}/`) && (best === undefined || remote.length > best.length)) {
            best = remote;
        }
    }
    if (best !== undefined) {
        return { remote: best, name: shortName.substring(best.length + 1) };
    }
    const slash = shortName.indexOf('/');
    return slash < 0 ? { remote: shortName, name: '' } : { remote: shortName.substring(0, slash), name: shortName.substring(slash + 1) };
}

function parseTrack(track: string): { ahead?: number; behind?: number } {
    const ahead = /ahead (\d+)/.exec(track);
    const behind = /behind (\d+)/.exec(track);
    return {
        ahead: ahead ? Number(ahead[1]) : (track.trim() === 'gone' ? undefined : 0),
        behind: behind ? Number(behind[1]) : (track.trim() === 'gone' ? undefined : 0)
    };
}

/** Refs of `git for-each-ref --format=FACADE_REF_FORMAT`; symbolic refs (origin/HEAD) are skipped. */
export function parseRefs(output: string, remoteNames: readonly string[]): Branch[] {
    const refs: Branch[] = [];
    for (const line of output.split('\n')) {
        if (!line) {
            continue;
        }
        const [fullName = '', oid = '', peeled = '', upstream = '', track = '', symref = ''] = line.split('\0');
        if (!fullName || symref) {
            continue;
        }
        if (fullName.startsWith('refs/heads/')) {
            const name = fullName.substring('refs/heads/'.length);
            if (upstream) {
                const split = splitRemoteRef(upstream, remoteNames);
                refs.push({ type: RefType.Head, name, commit: oid, upstream: { remote: split.remote, name: split.name }, ...parseTrack(track) });
            } else {
                refs.push({ type: RefType.Head, name, commit: oid });
            }
        } else if (fullName.startsWith('refs/remotes/')) {
            const name = fullName.substring('refs/remotes/'.length);
            refs.push({ type: RefType.RemoteHead, name, commit: oid, remote: splitRemoteRef(name, remoteNames).remote });
        } else if (fullName.startsWith('refs/tags/')) {
            refs.push({ type: RefType.Tag, name: fullName.substring('refs/tags/'.length), commit: peeled || oid });
        }
    }
    return refs;
}

/** for-each-ref arguments of a RefQuery-like request (VS Code's Repository.getRefs). */
export function refQueryArgs(query: { readonly contains?: string; readonly count?: number; readonly pattern?: string | readonly string[]; readonly sort?: string }, defaultPatterns: readonly string[]): string[] {
    const args = ['for-each-ref', `--format=${FACADE_REF_FORMAT}`];
    if (query.count) {
        args.push(`--count=${query.count}`);
    }
    if (query.sort === 'committerdate') {
        args.push('--sort=-committerdate');
    }
    if (query.contains) {
        args.push('--contains', query.contains);
    }
    const patterns = query.pattern === undefined ? defaultPatterns : typeof query.pattern === 'string' ? [query.pattern] : query.pattern;
    args.push(...patterns.map(pattern => pattern.startsWith('refs/') ? pattern : `refs/${pattern}`));
    return args;
}

// ---------------------------------------------------------------------------------------------------------
// Log

const RS = '\x1e';
const US = '\x1f';

/**
 * `git log` format of parseLog: a record separator, then unit-separated fields; the trailing separator ends
 * the body, so whatever follows it (the `--shortstat` line) is never mistaken for the message.
 */
export const FACADE_LOG_FORMAT = '%x1e%H%x1f%aN%x1f%aE%x1f%at%x1f%ct%x1f%P%x1f%D%x1f%B%x1f';

function parseShortStat(text: string): CommitShortStat | undefined {
    const files = /(\d+) files? changed/.exec(text);
    if (!files) {
        return undefined;
    }
    const insertions = /(\d+) insertions?\(\+\)/.exec(text);
    const deletions = /(\d+) deletions?\(-\)/.exec(text);
    return {
        files: Number(files[1]),
        insertions: insertions ? Number(insertions[1]) : 0,
        deletions: deletions ? Number(deletions[1]) : 0
    };
}

export function parseLog(output: string): Commit[] {
    const commits: Commit[] = [];
    for (const record of output.split(RS)) {
        const fields = record.split(US);
        if (fields.length < 9) {
            continue;
        }
        const [hash = '', authorName = '', authorEmail = '', authorTime = '', commitTime = '', parents = '', refs = '', body = '', rest = ''] = fields;
        if (!/^[0-9a-f]{4,}$/.test(hash.trim())) {
            continue;
        }
        const shortStat = parseShortStat(rest);
        const commit: Commit = {
            hash: hash.trim(),
            message: body.replace(/\s+$/, ''),
            parents: parents ? parents.split(' ').filter(p => p.length > 0) : [],
            authorDate: new Date(Number(authorTime) * 1000),
            authorName,
            authorEmail,
            commitDate: new Date(Number(commitTime) * 1000),
            refNames: refs ? refs.split(', ').map(name => name.trim()).filter(name => name.length > 0) : [],
            ...(shortStat ? { shortStat } : {})
        };
        commits.push(commit);
    }
    return commits;
}

export interface LogRequest {
    readonly maxEntries?: number;
    readonly path?: string;
    readonly range?: string;
    readonly reverse?: boolean;
    readonly sortByAuthorDate?: boolean;
    readonly shortStats?: boolean;
    readonly author?: string;
    readonly grep?: string;
    readonly refNames?: readonly string[];
    readonly maxParents?: number;
    readonly skip?: number;
}

/** `git log` arguments of VS Code's LogOptions (default: 32 entries of HEAD). `path` must be repository-relative. */
export function logArgs(options: LogRequest = {}): string[] {
    const args = ['log', `--format=${FACADE_LOG_FORMAT}`, `-n${options.maxEntries ?? 32}`];
    if (options.reverse) {
        args.push('--reverse');
    }
    if (options.sortByAuthorDate) {
        args.push('--author-date-order');
    }
    if (options.shortStats) {
        args.push('--shortstat');
    }
    if (options.author) {
        args.push(`--author=${options.author}`);
    }
    if (options.grep) {
        args.push(`--grep=${options.grep}`);
    }
    if (options.maxParents !== undefined) {
        args.push(`--max-parents=${options.maxParents}`);
    }
    if (options.skip) {
        args.push(`--skip=${options.skip}`);
    }
    if (options.range) {
        args.push(options.range);
    } else if (options.refNames && options.refNames.length > 0) {
        args.push(...options.refNames);
    }
    args.push('--');
    if (options.path) {
        args.push(options.path);
    }
    return args;
}

// ---------------------------------------------------------------------------------------------------------
// Diffs

export interface NameStatusEntry {
    readonly status: Status;
    /** Repository-relative path (new path of a rename / copy). */
    readonly path: string;
    readonly origPath?: string;
}

/** `git diff --name-status -z`: "M\0path\0", "R100\0old\0new\0". Unknown letters are skipped. */
export function parseNameStatus(output: string): NameStatusEntry[] {
    const entries: NameStatusEntry[] = [];
    const fields = output.split('\0');
    let index = 0;
    while (index < fields.length) {
        const letter = fields[index++] ?? '';
        if (!letter) {
            continue;
        }
        const status = statusOfDiffLetter(letter);
        if (letter.startsWith('R') || letter.startsWith('C')) {
            const origPath = fields[index++] ?? '';
            const path = fields[index++] ?? '';
            if (status !== undefined && path) {
                entries.push({ status, path, origPath });
            }
        } else {
            const path = fields[index++] ?? '';
            if (status !== undefined && path) {
                entries.push({ status, path });
            }
        }
    }
    return entries;
}

// ---------------------------------------------------------------------------------------------------------
// Config and objects

/** `git config -l -z`: "key\nvalue\0" (a key without value has no newline). */
export function parseConfigList(output: string): { key: string; value: string }[] {
    const result: { key: string; value: string }[] = [];
    for (const entry of output.split('\0')) {
        if (!entry) {
            continue;
        }
        const newline = entry.indexOf('\n');
        result.push(newline < 0 ? { key: entry, value: '' } : { key: entry.substring(0, newline), value: entry.substring(newline + 1) });
    }
    return result;
}

/** `git ls-tree -l <treeish> -- path`: "<mode> <type> <object> <size>\t<path>". */
export function parseLsTree(output: string): { mode: string; object: string; size: number } | undefined {
    const match = /^(\S+)\s+(\S+)\s+([0-9a-f]+)\s+(\d+|-)\t/.exec(output);
    return match ? { mode: match[1]!, object: match[3]!, size: match[4] === '-' ? 0 : Number(match[4]) } : undefined;
}

/** `git ls-files --stage -- path`: "<mode> <object> <stage>\t<path>". */
export function parseLsFilesStage(output: string): { mode: string; object: string } | undefined {
    const match = /^(\S+)\s+([0-9a-f]+)\s+\d+\t/.exec(output);
    return match ? { mode: match[1]!, object: match[2]! } : undefined;
}

/** Binary sniffing like VS Code's detectObjectType: a NUL byte in the first 8000 bytes. */
export function isBinary(bytes: Uint8Array): boolean {
    const end = Math.min(bytes.length, 8000);
    for (let i = 0; i < end; i++) {
        if (bytes[i] === 0) {
            return true;
        }
    }
    return false;
}
