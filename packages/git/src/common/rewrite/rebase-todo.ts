import type { GitRebaseAction, GitRebaseEntry } from '../git-advanced-protocol.js';

/**
 * Interactive rebase without an editor (stage 6, docs/stage6-design.md «Rewrite»): the backend replaces
 * git's todo file with the one built here (GIT_SEQUENCE_EDITOR) and never lets git open an editor.
 *
 *  - pick / edit / squash / fixup / drop map to the same git commands;
 *  - reword with a message = `pick` + `exec git commit --amend -F <file>` (no editor); without a message
 *    the commit keeps its message (a plain pick);
 *  - a squash group (a commit followed by squash / fixup commits) gets its message from the first squash
 *    entry of the group that has one: `exec git commit --amend -F <file>` after the group's last entry.
 *    Without one, git's combined message is kept (GIT_EDITOR=true).
 */

export const REBASE_ACTIONS: readonly GitRebaseAction[] = ['pick', 'reword', 'edit', 'squash', 'fixup', 'drop'];

export function isRebaseAction(value: unknown): value is GitRebaseAction {
    return typeof value === 'string' && (REBASE_ACTIONS as readonly string[]).includes(value);
}

/** squash / fixup: melds into the previous kept commit. */
export function isMeldAction(action: GitRebaseAction): boolean {
    return action === 'squash' || action === 'fixup';
}

/**
 * Why `entries` cannot be rebased, or undefined when they can: every plan commit exactly once, known
 * actions, the first kept commit is not squash / fixup, at least one commit kept, reword messages not empty.
 */
export function validateRebaseEntries(planOids: readonly string[], entries: readonly GitRebaseEntry[]): string | undefined {
    if (entries.length === 0) {
        return 'There are no commits to rebase';
    }
    const plan = new Set(planOids);
    const seen = new Set<string>();
    for (const entry of entries) {
        if (!isRebaseAction(entry.action)) {
            return `Unknown rebase action: ${String(entry.action)}`;
        }
        if (!plan.has(entry.oid)) {
            return `Commit ${entry.oid.substring(0, 8)} is not in the rebased range`;
        }
        if (seen.has(entry.oid)) {
            return `Commit ${entry.oid.substring(0, 8)} is listed twice`;
        }
        seen.add(entry.oid);
        if (entry.action === 'reword' && entry.message !== undefined && entry.message.trim() === '') {
            return 'The commit message cannot be empty';
        }
    }
    if (seen.size !== plan.size) {
        const missing = planOids.find(oid => !seen.has(oid));
        return `Commit ${missing?.substring(0, 8) ?? ''} is missing from the rebase list`;
    }
    const kept = entries.filter(entry => entry.action !== 'drop');
    if (kept.length === 0) {
        return 'At least one commit must be kept (use Reset to drop all of them)';
    }
    if (isMeldAction(kept[0].action)) {
        return `The first commit cannot be ${kept[0].action === 'squash' ? 'squashed' : 'fixed up'}: there is no previous commit`;
    }
    for (const entry of kept) {
        if (entry.action === 'squash' && entry.message !== undefined && entry.message.trim() === '') {
            return 'The commit message cannot be empty';
        }
    }
    return undefined;
}

export interface RebaseTodoMessage {
    /** File name (inside the backend's message folder). */
    readonly name: string;
    readonly text: string;
}

export interface RebaseTodoScript {
    /** Content of git's todo file. */
    readonly todo: string;
    /** Message files the `exec` lines read. */
    readonly messages: readonly RebaseTodoMessage[];
}

/** POSIX shell single-quoting for the `exec` lines. */
export function shellQuote(value: string): string {
    return `'${value.replace(/'/g, `'\\''`)}'`;
}

function amendLine(file: string): string {
    return `exec git commit --amend --no-verify --allow-empty -F ${shellQuote(file)}`;
}

/** A message as git stores it: no trailing blank lines, one final newline. */
function normalizeMessage(text: string): string {
    return text.replace(/\r\n/g, '\n').replace(/\s+$/, '') + '\n';
}

/**
 * Builds the todo file. `entries` must be valid (validateRebaseEntries); `messagePath` maps a message
 * file name to the absolute path the backend writes it to.
 */
export function buildRebaseTodo(entries: readonly GitRebaseEntry[], messagePath: (name: string) => string): RebaseTodoScript {
    const lines: string[] = [];
    const messages: RebaseTodoMessage[] = [];
    const addMessage = (text: string): string => {
        const name = `message-${messages.length + 1}.txt`;
        messages.push({ name, text: normalizeMessage(text) });
        return messagePath(name);
    };
    const kept = entries.filter(entry => entry.action !== 'drop');
    let groupMessage: string | undefined;
    for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        switch (entry.action) {
            case 'drop':
                lines.push(`drop ${entry.oid}`);
                continue;
            case 'reword':
                lines.push(`pick ${entry.oid}`);
                if (entry.message !== undefined) {
                    lines.push(amendLine(addMessage(entry.message)));
                }
                break;
            case 'squash':
                lines.push(`squash ${entry.oid}`);
                if (groupMessage === undefined && entry.message !== undefined) {
                    groupMessage = entry.message;
                }
                break;
            default:
                lines.push(`${entry.action} ${entry.oid}`);
        }
        // The group ends at the last kept commit before the next non-meld one.
        const keptIndex = kept.indexOf(entry);
        const next = kept[keptIndex + 1];
        if (next === undefined || !isMeldAction(next.action)) {
            if (groupMessage !== undefined) {
                lines.push(amendLine(addMessage(groupMessage)));
            }
            groupMessage = undefined;
        }
    }
    return { todo: lines.join('\n') + '\n', messages };
}

/** The message a squash group gets by default: the messages of its non-fixup commits, as git combines them. */
export function defaultSquashMessage(messages: readonly string[]): string {
    return messages.map(message => message.replace(/\s+$/, '')).filter(Boolean).join('\n\n');
}

/**
 * Index ranges of squash groups in `actions` (dropped rows skipped): [head, …melds]. Groups of one
 * commit are not listed.
 */
export function squashGroups(actions: readonly GitRebaseAction[]): number[][] {
    const groups: number[][] = [];
    let current: number[] | undefined;
    for (let i = 0; i < actions.length; i++) {
        const action = actions[i];
        if (action === 'drop') {
            continue;
        }
        if (isMeldAction(action) && current) {
            current.push(i);
            continue;
        }
        if (current && current.length > 1) {
            groups.push(current);
        }
        current = isMeldAction(action) ? undefined : [i];
    }
    if (current && current.length > 1) {
        groups.push(current);
    }
    return groups;
}
