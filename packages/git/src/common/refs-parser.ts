import type { GitChange, GitChangeKind, GitCommitSummary, GitRef, GitRemote } from './git-protocol.js';

/** Pure parsers for ref / log / remote listings. */

/** `git for-each-ref` format matching parseForEachRef: fields separated by NUL, one ref per line. */
export const FOR_EACH_REF_FORMAT = '%(refname)%00%(objectname)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(HEAD)%00%(committerdate:unix)%00%(symref)';

export function parseTrack(track: string): { ahead: number; behind: number; gone: boolean } {
    if (track.trim() === 'gone') {
        return { ahead: 0, behind: 0, gone: true };
    }
    const ahead = /ahead (\d+)/.exec(track);
    const behind = /behind (\d+)/.exec(track);
    return { ahead: ahead ? Number(ahead[1]) : 0, behind: behind ? Number(behind[1]) : 0, gone: false };
}

/** Refs of `git for-each-ref --format=FOR_EACH_REF_FORMAT refs/heads refs/remotes refs/tags`; symbolic refs (origin/HEAD) skipped. */
export function parseForEachRef(output: string): GitRef[] {
    const refs: GitRef[] = [];
    for (const line of output.split('\n')) {
        if (!line) {
            continue;
        }
        const [fullName, oid, upstream, track, head, date, symref] = line.split('\0');
        if (!fullName || symref) {
            continue;
        }
        let type: GitRef['type'];
        let name: string;
        if (fullName.startsWith('refs/heads/')) {
            type = 'local';
            name = fullName.substring('refs/heads/'.length);
        } else if (fullName.startsWith('refs/remotes/')) {
            type = 'remote';
            name = fullName.substring('refs/remotes/'.length);
        } else if (fullName.startsWith('refs/tags/')) {
            type = 'tag';
            name = fullName.substring('refs/tags/'.length);
        } else {
            continue;
        }
        const ref: { -readonly [K in keyof GitRef]: GitRef[K] } = { name, fullName, type, oid: oid ?? '' };
        const seconds = Number(date);
        if (date && Number.isFinite(seconds)) {
            ref.committedAt = seconds * 1000;
        }
        if (type === 'local') {
            ref.current = head === '*';
            if (upstream) {
                const parsed = parseTrack(track ?? '');
                ref.upstream = upstream;
                ref.ahead = parsed.ahead;
                ref.behind = parsed.behind;
                if (parsed.gone) {
                    ref.upstreamGone = true;
                }
            }
        }
        refs.push(ref);
    }
    return refs;
}

/**
 * Recently checked-out branches from `git log -g --format=%gs HEAD` (reflog subjects, newest first):
 * "checkout: moving from A to B". Returns unique names, newest first (both the target and the source of
 * every checkout, in that order).
 */
export function parseRecentBranches(reflogSubjects: string): string[] {
    const result: string[] = [];
    const seen = new Set<string>();
    const add = (name: string): void => {
        if (name && !seen.has(name)) {
            seen.add(name);
            result.push(name);
        }
    };
    for (const line of reflogSubjects.split('\n')) {
        const match = /^checkout: moving from (.+) to (.+)$/.exec(line.trim());
        if (match) {
            add(match[2]);
            add(match[1]);
        }
    }
    return result;
}

/** `git remote -v`. */
export function parseRemotes(output: string): GitRemote[] {
    const remotes = new Map<string, { name: string; fetchUrl: string; pushUrl: string }>();
    for (const line of output.split('\n')) {
        const match = /^(\S+)\t(.*) \((fetch|push)\)$/.exec(line);
        if (!match) {
            continue;
        }
        const [, name, url, kind] = match;
        const remote = remotes.get(name) ?? { name, fetchUrl: '', pushUrl: '' };
        if (kind === 'fetch') {
            remote.fetchUrl = url;
        } else {
            remote.pushUrl = url;
        }
        remotes.set(name, remote);
    }
    return [...remotes.values()].map(r => ({ name: r.name, fetchUrl: r.fetchUrl, pushUrl: r.pushUrl || r.fetchUrl }));
}

/** `git log -z` format matching parseLogSummaries. */
export const LOG_SUMMARY_FORMAT = '%H%x1f%h%x1f%s%x1f%an%x1f%at';

export function parseLogSummaries(output: string): GitCommitSummary[] {
    const commits: GitCommitSummary[] = [];
    for (const record of output.split('\0')) {
        const trimmed = record.replace(/^\n/, '');
        if (!trimmed) {
            continue;
        }
        const [oid, shortOid, subject, author, date] = trimmed.split('\x1f');
        if (!oid) {
            continue;
        }
        commits.push({ oid, shortOid: shortOid ?? oid.substring(0, 7), subject: subject ?? '', author: author ?? '', date: Number(date) * 1000 });
    }
    return commits;
}

function kindOfLetter(letter: string): GitChangeKind {
    switch (letter) {
        case 'A': return 'added';
        case 'D': return 'deleted';
        case 'R': return 'renamed';
        case 'C': return 'copied';
        case 'T': return 'typechange';
        case 'U': return 'conflict';
        default: return 'modified';
    }
}

/** `git diff --name-status -z a...b`: "M\0path\0", "R100\0old\0new\0". */
export function parseNameStatus(output: string): GitChange[] {
    const fields = output.split('\0');
    const changes: GitChange[] = [];
    for (let i = 0; i < fields.length; i++) {
        const status = fields[i];
        if (!status) {
            continue;
        }
        const letter = status.charAt(0);
        const kind = kindOfLetter(letter);
        if (letter === 'R' || letter === 'C') {
            const origPath = fields[i + 1];
            const path = fields[i + 2];
            i += 2;
            if (path !== undefined && origPath !== undefined) {
                changes.push({ path, origPath, kind, xy: `${letter}.`, staged: true, unstaged: false });
            }
        } else {
            const path = fields[i + 1];
            i += 1;
            if (path !== undefined) {
                changes.push({ path, kind, xy: `${letter}.`, staged: true, unstaged: false });
            }
        }
    }
    return changes;
}

/** Paths of `git diff --name-only -z`. */
export function parseNulList(output: string): string[] {
    return output.split('\0').filter(p => p.length > 0);
}
