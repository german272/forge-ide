import type { GitAuthor, GitCommitDetails, GitLogCommit, GitLogRef } from '../git-advanced-protocol.js';
import { parseNameStatus } from '../refs-parser.js';

/** Pure parsers of the Log's git output (`log -z`, `for-each-ref`, `show`, `shortlog`, `branch --contains`). */

const FIELD = '\x1f';

/** The empty tree: the left side of a root commit's diff. */
export const EMPTY_TREE_OID = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export const SHORT_OID_LENGTH = 8;

/** `git log -z --format=LOG_FORMAT`: oid, parents, author, e-mail, author date, subject (last: it may contain anything). */
export const LOG_FORMAT = '%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s';

/** Only the graph input (recomputing the lane state of an expired cursor). */
export const GRAPH_FORMAT = '%H%x1f%P';

export interface ParsedLogCommit {
    readonly oid: string;
    readonly parents: readonly string[];
    readonly author: string;
    readonly authorEmail: string;
    readonly date: number;
    readonly subject: string;
}

function records(output: string): string[] {
    return output.split('\0').map(record => record.replace(/^\n+/, '')).filter(record => record.length > 0);
}

function parents(field: string | undefined): string[] {
    return field ? field.split(' ').filter(Boolean) : [];
}

export function parseLogRecords(output: string): ParsedLogCommit[] {
    const commits: ParsedLogCommit[] = [];
    for (const record of records(output)) {
        const fields = record.split(FIELD);
        const oid = fields[0];
        if (!oid || fields.length < 6) {
            continue;
        }
        commits.push({
            oid,
            parents: parents(fields[1]),
            author: fields[2],
            authorEmail: fields[3],
            date: Number(fields[4]) * 1000,
            subject: fields.slice(5).join(FIELD)
        });
    }
    return commits;
}

export function parseGraphRecords(output: string): { readonly oid: string; readonly parents: readonly string[] }[] {
    return records(output).map(record => {
        const [oid, parentList] = record.split(FIELD);
        return { oid, parents: parents(parentList) };
    }).filter(commit => !!commit.oid);
}

// ---------------------------------------------------------------------------------------------------------
// Decorations

/** `git for-each-ref --format=DECORATION_FORMAT refs/heads refs/remotes refs/tags`. */
export const DECORATION_FORMAT = '%(refname)%00%(objectname)%00%(*objectname)%00%(symref)';

export interface Decorations {
    /** Commit id → its refs (current branch first, then local, remote, tags). */
    readonly byOid: ReadonlyMap<string, readonly GitLogRef[]>;
    /** The commit HEAD points to (undefined in an empty repository). */
    readonly headOid: string | undefined;
}

/** What `.git/HEAD` says: a branch ("ref: refs/heads/main") or a detached commit id. */
export interface HeadFile {
    readonly branch?: string;
    readonly oid?: string;
}

export function parseHeadFile(content: string): HeadFile {
    const text = content.trim();
    const match = /^ref:\s*refs\/heads\/(.+)$/.exec(text);
    if (match) {
        return { branch: match[1] };
    }
    return /^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(text) ? { oid: text.toLowerCase() } : {};
}

const REF_ORDER: Readonly<Record<GitLogRef['type'], number>> = { local: 0, remote: 1, tag: 2 };

export function parseDecorations(output: string, head: HeadFile): Decorations {
    const byOid = new Map<string, GitLogRef[]>();
    let headOid = head.oid;
    for (const line of output.split('\n')) {
        if (!line) {
            continue;
        }
        const [fullName, objectName, peeled, symref] = line.split('\0');
        if (!fullName || !objectName || symref) {
            continue;
        }
        let ref: GitLogRef;
        if (fullName.startsWith('refs/heads/')) {
            const name = fullName.substring('refs/heads/'.length);
            const current = name === head.branch;
            if (current) {
                headOid = objectName;
            }
            ref = current ? { name, type: 'local', head: true } : { name, type: 'local' };
        } else if (fullName.startsWith('refs/remotes/')) {
            ref = { name: fullName.substring('refs/remotes/'.length), type: 'remote' };
        } else if (fullName.startsWith('refs/tags/')) {
            ref = { name: fullName.substring('refs/tags/'.length), type: 'tag' };
        } else {
            continue;
        }
        // Annotated tags point to a tag object; the commit is the peeled object.
        const oid = peeled || objectName;
        const list = byOid.get(oid);
        if (list) {
            list.push(ref);
        } else {
            byOid.set(oid, [ref]);
        }
    }
    for (const list of byOid.values()) {
        list.sort((a, b) => (b.head ? 1 : 0) - (a.head ? 1 : 0) || REF_ORDER[a.type] - REF_ORDER[b.type] || a.name.localeCompare(b.name));
    }
    return { byOid, headOid };
}

export function toLogCommit(commit: ParsedLogCommit, decorations: Decorations): GitLogCommit {
    const refs = decorations.byOid.get(commit.oid) ?? [];
    const result: GitLogCommit = {
        oid: commit.oid,
        shortOid: commit.oid.substring(0, SHORT_OID_LENGTH),
        parents: commit.parents,
        subject: commit.subject,
        author: commit.author,
        authorEmail: commit.authorEmail,
        date: commit.date,
        refs
    };
    return commit.oid === decorations.headOid ? { ...result, isHead: true } : result;
}

// ---------------------------------------------------------------------------------------------------------
// Commit details

const DETAILS_END = '\x1e';

/**
 * `git show -z --name-status -M --diff-merges=first-parent --format=DETAILS_FORMAT <oid>`: the header
 * (ended by \x1e, the message may span lines), then the name-status entries.
 */
export const DETAILS_FORMAT = '%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ce%x1f%ct%x1f%B%x1e';

export function parseCommitDetails(output: string): GitCommitDetails | undefined {
    const end = output.indexOf(DETAILS_END);
    if (end < 0) {
        return undefined;
    }
    const fields = output.substring(0, end).replace(/^\n+/, '').split(FIELD);
    if (fields.length < 9 || !fields[0]) {
        return undefined;
    }
    const changes = parseNameStatus(output.substring(end + 1).replace(/^[\0\n]+/, ''));
    return {
        oid: fields[0],
        parents: parents(fields[1]),
        author: fields[2],
        authorEmail: fields[3],
        date: Number(fields[4]) * 1000,
        committer: fields[5],
        committerEmail: fields[6],
        commitDate: Number(fields[7]) * 1000,
        message: fields.slice(8).join(FIELD).replace(/\s+$/, ''),
        changes
    };
}

// ---------------------------------------------------------------------------------------------------------
// Authors, containing refs

/** `git shortlog -sne`: "   12\tName <mail>" lines, most commits first. */
export function parseShortlog(output: string, max: number): GitAuthor[] {
    const counted: { author: GitAuthor; count: number }[] = [];
    const seen = new Set<string>();
    for (const line of output.split('\n')) {
        const match = /^\s*(\d+)\t(.*?)\s*<([^>]*)>\s*$/.exec(line);
        if (!match) {
            continue;
        }
        const key = `${match[2]}\0${match[3]}`;
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        counted.push({ author: { name: match[2], email: match[3] }, count: Number(match[1]) });
    }
    counted.sort((a, b) => b.count - a.count);
    return counted.slice(0, max).map(entry => entry.author);
}

/** `git branch -a --contains <oid> --format=%(refname)%00%(symref)`: local then remote short names. */
export function parseContainingBranches(output: string): string[] {
    const local: string[] = [];
    const remote: string[] = [];
    for (const line of output.split('\n')) {
        const [fullName, symref] = line.split('\0');
        if (!fullName || symref) {
            continue;
        }
        if (fullName.startsWith('refs/heads/')) {
            local.push(fullName.substring('refs/heads/'.length));
        } else if (fullName.startsWith('refs/remotes/')) {
            remote.push(fullName.substring('refs/remotes/'.length));
        }
    }
    return [...local.sort(), ...remote.sort()];
}

export function parseLines(output: string): string[] {
    return output.split('\n').map(line => line.trim()).filter(Boolean);
}
