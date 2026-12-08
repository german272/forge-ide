import type { GitLogCommit } from '../git-advanced-protocol.js';

/** Most commits an interactive rebase plan may hold (the dialog is virtualized, the todo stays sane). */
export const MAX_REBASE_COMMITS = 2000;

export type GitRebasePlanCommit = GitLogCommit & { readonly message: string };

const FIELD = '\x1f';

/** `git log -z --format=…` of the rebase plan: oid, short oid, parents, author, e-mail, date, full message. */
export const REBASE_PLAN_FORMAT = ['%H', '%h', '%P', '%an', '%ae', '%at', '%B'].join('%x1f');

/** Parses `git log -z --format=REBASE_PLAN_FORMAT` (records separated by NUL). */
export function parseRebasePlanLog(stdout: string): GitRebasePlanCommit[] {
    const commits: GitRebasePlanCommit[] = [];
    for (const record of stdout.split('\0')) {
        const text = record.replace(/^\n/, '');
        if (!text) {
            continue;
        }
        const fields = text.split(FIELD);
        if (fields.length < 7) {
            continue;
        }
        const [oid, shortOid, parents, author, authorEmail, date] = fields;
        const message = fields.slice(6).join(FIELD).replace(/\s+$/, '');
        commits.push({
            oid,
            shortOid,
            parents: parents.split(' ').filter(Boolean),
            subject: message.split('\n', 1)[0] ?? '',
            author,
            authorEmail,
            date: Number(date) * 1000,
            refs: [],
            message
        });
    }
    return commits;
}

/** Why a plan cannot be rebased interactively because of its commits (merges), or undefined. */
export function planCommitsBlocked(commits: readonly GitLogCommit[]): string | undefined {
    const merge = commits.find(commit => commit.parents.length > 1);
    if (merge) {
        return `The range contains a merge commit (${merge.shortOid} ${merge.subject}): interactive rebase of merge commits is not supported`;
    }
    return undefined;
}
