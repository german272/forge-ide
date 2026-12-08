import type { GitStashEntry } from '../git-advanced-protocol.js';

/**
 * Pure helpers of git stash (stage 6, owner: Stash/Shelf). No Node / Theia imports: unit-tested in plain mocha.
 */

/** `git stash list -z --format=STASH_LIST_FORMAT`: commit id, committer date (s), reflog subject. */
export const STASH_LIST_FORMAT = '%H%x1f%ct%x1f%gs';

const FIELD = '\x1f';

/** "stash@{3}" (what we accept as a stash ref from the frontend). */
export const STASH_REF = /^stash@\{(\d+)\}$/;

export function stashRef(index: number): string {
    return `stash@{${index}}`;
}

/** A stash ref (`stash@{n}`) or a full / abbreviated commit id; never an option or a range. */
export function isValidStashRef(ref: string): boolean {
    return STASH_REF.test(ref) || /^[0-9a-f]{7,64}$/i.test(ref);
}

/**
 * Branch and message of a stash reflog subject: "WIP on main: 1a2b3c4 subject" (no message given) or
 * "On main: my message". "(no branch)" (detached HEAD) gives no branch. Other subjects (autostash, …)
 * are kept as the message.
 */
export function parseStashSubject(subject: string): { readonly branch?: string; readonly message: string } {
    const wip = /^WIP on (.+?): (.*)$/s.exec(subject);
    if (wip) {
        return { branch: branchName(wip[1]), message: subject };
    }
    const custom = /^On (.+?): (.*)$/s.exec(subject);
    if (custom) {
        return { branch: branchName(custom[1]), message: custom[2] };
    }
    return { message: subject };
}

function branchName(raw: string): string | undefined {
    return raw === '(no branch)' ? undefined : raw;
}

/** Entries of `git stash list -z --format=STASH_LIST_FORMAT`, newest first (stash@{0} first). */
export function parseStashList(output: string): GitStashEntry[] {
    const entries: GitStashEntry[] = [];
    for (const record of output.split('\0')) {
        const trimmed = record.replace(/^\n+/, '');
        if (!trimmed) {
            continue;
        }
        const [oid, time, ...rest] = trimmed.split(FIELD);
        if (!oid || !/^[0-9a-f]{40,64}$/i.test(oid)) {
            continue;
        }
        const subject = rest.join(FIELD).replace(/\n+$/, '');
        const { branch, message } = parseStashSubject(subject);
        const index = entries.length;
        const seconds = Number(time);
        entries.push({
            ref: stashRef(index),
            index,
            oid,
            message,
            branch,
            date: Number.isFinite(seconds) ? seconds * 1000 : 0
        });
    }
    return entries;
}
