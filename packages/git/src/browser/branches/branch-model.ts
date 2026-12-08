/**
 * Pure logic of the branches UI: branch labels, ahead/behind, popup rows (filtering, grouping, keyboard
 * moves), per-branch actions, the fetch footer, push target defaults and operation result texts.
 * No Theia imports, so it is unit-tested in plain mocha.
 */
import type {
    GitBranches, GitBranchState, GitFetchInfo, GitOperation, GitOperationResult, GitRef, GitRepository, GitStatus
} from '../../common/git-protocol.js';

export const SHORT_OID_LENGTH = 8;

export function shortOid(oid: string): string {
    return oid.substring(0, SHORT_OID_LENGTH);
}

const OPERATION_LABELS: Readonly<Record<GitOperation, string>> = {
    'merge': 'merging',
    'rebase': 'rebasing',
    'cherry-pick': 'cherry-picking',
    'revert': 'reverting',
    'bisect': 'bisecting'
};

/** "main", "a1b2c3d4" when detached, "main (rebasing)" with an operation in progress. */
export function branchLabel(branch: GitBranchState, operation?: GitOperation): string {
    let name: string;
    if (branch.head !== undefined && !branch.detached) {
        name = branch.head;
    } else if (branch.oid !== undefined) {
        name = shortOid(branch.oid);
    } else {
        name = branch.head ?? 'no commits';
    }
    return operation ? `${name} (${OPERATION_LABELS[operation]})` : name;
}

/** "↑1 ↓2", "↑1", "" when in sync. */
export function aheadBehindText(ahead: number | undefined, behind: number | undefined): string {
    const parts: string[] = [];
    if (ahead && ahead > 0) {
        parts.push(`↑${ahead}`);
    }
    if (behind && behind > 0) {
        parts.push(`↓${behind}`);
    }
    return parts.join(' ');
}

function plural(count: number, word: string): string {
    return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** What the title bar button and the status bar item show for the primary repository. */
export interface BranchIndicator {
    readonly label: string;
    readonly ahead: number;
    readonly behind: number;
    readonly tooltip: string;
    /** Status bar text with a codicon: "$(git-branch) main ↑1 ↓2". */
    readonly statusText: string;
}

export function branchIndicator(repo: GitRepository, status: GitStatus | undefined): BranchIndicator {
    if (!status) {
        return { label: '…', ahead: 0, behind: 0, tooltip: `Git: ${repo.name}`, statusText: '$(git-branch) …' };
    }
    const { branch } = status;
    const label = branchLabel(branch, status.operation);
    const lines = [`Git branch: ${label}`];
    if (branch.detached) {
        lines[0] = `Git: detached HEAD at ${label}`;
    }
    if (branch.upstream) {
        const sync = branch.ahead || branch.behind
            ? [branch.ahead ? `${plural(branch.ahead, 'commit')} to push` : '', branch.behind ? `${plural(branch.behind, 'commit')} to pull` : '']
                .filter(Boolean).join(', ')
            : 'up to date';
        lines.push(`Upstream ${branch.upstream}: ${sync}`);
    } else if (!branch.detached && branch.head !== undefined) {
        lines.push('No upstream branch');
    }
    lines.push(`Repository: ${repo.name}`);
    const sync = aheadBehindText(branch.ahead, branch.behind);
    return {
        label,
        ahead: branch.ahead,
        behind: branch.behind,
        tooltip: lines.join('\n'),
        statusText: `$(git-branch) ${label}${sync ? ` ${sync}` : ''}`
    };
}

// ---------------------------------------------------------------------------------------------------------
// Popup rows

export type PopupActionId = 'new-branch' | 'checkout-revision';
export type BranchGroup = 'recent' | 'local' | 'remote';

export type PopupRow =
    | { readonly kind: 'action'; readonly id: PopupActionId; readonly label: string; readonly hint?: string }
    | { readonly kind: 'header'; readonly label: string }
    | { readonly kind: 'branch'; readonly group: BranchGroup; readonly ref: GitRef; readonly current: boolean }
    | { readonly kind: 'empty'; readonly label: string };

export const POPUP_ACTIONS: readonly PopupRow[] = [
    { kind: 'action', id: 'new-branch', label: 'New Branch…', hint: '⌥⇧N' },
    { kind: 'action', id: 'checkout-revision', label: 'Checkout Tag or Revision…' }
];

/** Case-insensitive: every whitespace-separated word of the query occurs in the name. */
export function matchesQuery(name: string, query: string): boolean {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const lower = name.toLowerCase();
    return words.every(word => lower.includes(word));
}

/** Remote refs without the symbolic `origin/HEAD`. */
export function isRemoteHead(ref: GitRef): boolean {
    return ref.type === 'remote' && (ref.name.endsWith('/HEAD') || !ref.name.includes('/'));
}

function byName(a: GitRef, b: GitRef): number {
    return a.name.localeCompare(b.name);
}

/**
 * Rows of the popup. Without a query: the actions, then Recent (recently checked out), Local (current
 * first) and Remote. With a query: only the matching Local and Remote branches.
 */
export function buildPopupRows(branches: GitBranches, query: string): PopupRow[] {
    const filtering = query.trim().length > 0;
    const current = branches.current;
    const rows: PopupRow[] = filtering ? [] : [...POPUP_ACTIONS];
    const localByName = new Map(branches.local.map(ref => [ref.name, ref]));
    const branchRow = (group: BranchGroup, ref: GitRef): PopupRow => ({ kind: 'branch', group, ref, current: ref.type === 'local' && ref.name === current });

    if (!filtering) {
        const recent = branches.recent
            .filter(name => name !== current)
            .map(name => localByName.get(name))
            .filter((ref): ref is GitRef => ref !== undefined);
        if (recent.length > 0) {
            rows.push({ kind: 'header', label: 'Recent' });
            rows.push(...recent.map(ref => branchRow('recent', ref)));
        }
    }
    const local = branches.local
        .filter(ref => !filtering || matchesQuery(ref.name, query))
        .sort((a, b) => (a.name === current ? -1 : b.name === current ? 1 : byName(a, b)));
    if (local.length > 0) {
        rows.push({ kind: 'header', label: 'Local' });
        rows.push(...local.map(ref => branchRow('local', ref)));
    }
    const remote = branches.remote
        .filter(ref => !isRemoteHead(ref) && (!filtering || matchesQuery(ref.name, query)))
        .sort(byName);
    if (remote.length > 0) {
        rows.push({ kind: 'header', label: 'Remote' });
        rows.push(...remote.map(ref => branchRow('remote', ref)));
    }
    if (filtering && local.length === 0 && remote.length === 0) {
        rows.push({ kind: 'empty', label: 'No matching branches' });
    }
    return rows;
}

export function isSelectableRow(row: PopupRow | undefined): boolean {
    return row !== undefined && (row.kind === 'action' || row.kind === 'branch');
}

/** Index of the row to select by default: the first branch when filtering, else the first row. */
export function initialSelection(rows: readonly PopupRow[], filtering: boolean): number {
    if (filtering) {
        const branch = rows.findIndex(row => row.kind === 'branch');
        if (branch >= 0) {
            return branch;
        }
    }
    return rows.findIndex(isSelectableRow);
}

/** Next selectable row in the direction (wraps around); -1 when there is none. */
export function moveSelection(rows: readonly PopupRow[], from: number, delta: 1 | -1): number {
    const count = rows.length;
    if (count === 0) {
        return -1;
    }
    let index = from;
    for (let step = 0; step < count; step++) {
        index = index < 0 ? (delta > 0 ? 0 : count - 1) : (index + delta + count) % count;
        if (isSelectableRow(rows[index])) {
            return index;
        }
    }
    return -1;
}

/** Same row identity after a reload (so the selection survives a refresh). */
export function rowKey(row: PopupRow): string {
    switch (row.kind) {
        case 'action': return `action:${row.id}`;
        case 'branch': return `${row.group}:${row.ref.name}`;
        case 'header': return `header:${row.label}`;
        default: return 'empty';
    }
}

// ---------------------------------------------------------------------------------------------------------
// Per-branch actions (the submenu)

export type BranchActionId = 'checkout' | 'new-branch-from' | 'compare' | 'diff-working' | 'rebase' | 'merge' | 'pull' | 'push' | 'rename' | 'delete';

export interface BranchAction {
    readonly id: BranchActionId;
    readonly label: string;
    readonly separatorBefore?: boolean;
    readonly danger?: boolean;
}

/** The submenu of a branch, WebStorm order; `current` is the checked out branch (undefined when detached). */
export function branchActions(ref: GitRef, current: string | undefined): BranchAction[] {
    const isCurrent = ref.type === 'local' && ref.name === current;
    const head = current ?? 'HEAD';
    const actions: BranchAction[] = [];
    if (!isCurrent) {
        actions.push({ id: 'checkout', label: 'Checkout' });
    }
    actions.push({ id: 'new-branch-from', label: `New Branch from '${ref.name}'…` });
    if (!isCurrent) {
        actions.push({ id: 'compare', label: 'Compare with current', separatorBefore: true });
    }
    actions.push({ id: 'diff-working', label: 'Show diff with working tree', separatorBefore: isCurrent });
    if (!isCurrent) {
        actions.push({ id: 'rebase', label: `Rebase '${head}' onto '${ref.name}'`, separatorBefore: true });
        actions.push({ id: 'merge', label: `Merge '${ref.name}' into '${head}'` });
    }
    if (ref.type === 'remote') {
        actions.push({ id: 'pull', label: `Pull into '${head}'…`, separatorBefore: true });
    } else if (isCurrent) {
        actions.push({ id: 'pull', label: 'Pull…', separatorBefore: true });
    }
    if (ref.type === 'local') {
        actions.push({ id: 'push', label: 'Push…', separatorBefore: !isCurrent });
        actions.push({ id: 'rename', label: 'Rename…', separatorBefore: true });
    }
    if (!isCurrent) {
        actions.push({ id: 'delete', label: 'Delete', danger: true, separatorBefore: ref.type === 'remote' });
    }
    return actions;
}

// ---------------------------------------------------------------------------------------------------------
// Fetch footer

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "just now", "2 min ago", "3 h ago", "5 d ago". */
export function relativeTime(at: number, now: number): string {
    const elapsed = Math.max(0, now - at);
    if (elapsed < MINUTE) {
        return 'just now';
    }
    if (elapsed < HOUR) {
        return `${Math.floor(elapsed / MINUTE)} min ago`;
    }
    if (elapsed < DAY) {
        return `${Math.floor(elapsed / HOUR)} h ago`;
    }
    return `${Math.floor(elapsed / DAY)} d ago`;
}

/** "Fetched 2 min ago · auto every 10 min". */
export function fetchFooterText(info: GitFetchInfo | undefined, autoFetchMinutes: number, now: number): string {
    const last = info?.running
        ? 'Fetching…'
        : info?.lastFetchAt !== undefined ? `Fetched ${relativeTime(info.lastFetchAt, now)}` : 'Not fetched yet';
    const auto = autoFetchMinutes > 0 ? `auto every ${autoFetchMinutes} min` : 'auto fetch off';
    return `${last} · ${auto}`;
}

// ---------------------------------------------------------------------------------------------------------
// Push / pull targets

/** "origin/feat/x" with remotes [origin] → { remote: 'origin', branch: 'feat/x' } (longest remote name wins). */
export function splitRemoteRef(name: string, remotes: readonly string[]): { readonly remote: string; readonly branch: string } | undefined {
    let best: string | undefined;
    for (const remote of remotes) {
        if (name.startsWith(`${remote}/`) && name.length > remote.length + 1 && (!best || remote.length > best.length)) {
            best = remote;
        }
    }
    if (best !== undefined) {
        return { remote: best, branch: name.substring(best.length + 1) };
    }
    const slash = name.indexOf('/');
    return slash > 0 && slash < name.length - 1 && remotes.length === 0
        ? { remote: name.substring(0, slash), branch: name.substring(slash + 1) }
        : undefined;
}

export interface PushTarget {
    readonly remote: string;
    readonly remoteBranch: string;
    /** No upstream yet: push with --set-upstream. */
    readonly setUpstream: boolean;
}

/** The upstream when there is one; else 'origin' (or the first remote) and the same branch name. */
export function defaultPushTarget(branch: string, upstream: string | undefined, remotes: readonly string[]): PushTarget | undefined {
    if (remotes.length === 0) {
        return undefined;
    }
    const split = upstream ? splitRemoteRef(upstream, remotes) : undefined;
    if (split) {
        return { remote: split.remote, remoteBranch: split.branch, setUpstream: false };
    }
    return { remote: remotes.includes('origin') ? 'origin' : remotes[0], remoteBranch: branch, setUpstream: true };
}

/** Rough check of a branch name (git check-ref-format runs in the backend anyway). Empty = valid. */
export function validateBranchName(name: string, existing: readonly string[] = []): string {
    const value = name.trim();
    if (!value) {
        return 'Enter a branch name';
    }
    if (/[\s~^:?*[\\]|\.\.|@\{|\/\/|^[-/.]|[/.]$|\.lock$/.test(value) || value === '@') {
        return `'${value}' is not a valid branch name`;
    }
    if (existing.includes(value)) {
        return `Branch '${value}' already exists`;
    }
    return '';
}

// ---------------------------------------------------------------------------------------------------------
// Results

export type ResultSeverity = 'info' | 'warning' | 'error';

export interface ResultMessage {
    readonly severity: ResultSeverity;
    readonly text: string;
}

const MAX_LISTED_FILES = 10;
const MAX_ERROR_CHARS = 600;

/** "a.ts, b.ts and 3 more". */
export function listFiles(files: readonly string[], max = MAX_LISTED_FILES): string {
    if (files.length <= max) {
        return files.join(', ');
    }
    return `${files.slice(0, max).join(', ')} and ${files.length - max} more`;
}

/** The meaningful part of git's error output: lines without progress noise, capped. */
export function errorText(result: GitOperationResult): string {
    const raw = (result.error || result.output || 'unknown error').replace(/\r/g, '\n');
    const lines = raw.split('\n').map(line => line.trim()).filter(line => line && !/^(remote: )?(Counting|Compressing|Writing|Enumerating|Delta|Total|Receiving|Resolving) /.test(line));
    const text = lines.join('\n');
    return text.length > MAX_ERROR_CHARS ? `${text.substring(0, MAX_ERROR_CHARS)}…` : text;
}

/** Notification for a finished operation: `title` names it ("Checkout 'main'"), `success` is the text on success. */
export function resultMessage(title: string, result: GitOperationResult, success: string): ResultMessage {
    if (result.cancelled) {
        return { severity: 'info', text: `${title}: cancelled` };
    }
    if (result.conflicts && result.conflicts.length > 0) {
        return {
            severity: 'warning',
            text: `${title}: conflicts in ${plural(result.conflicts.length, 'file')}: ${listFiles(result.conflicts)}. Resolve them in the conflicts dialog (Git: Resolve Conflicts…).`
        };
    }
    if (!result.ok) {
        return { severity: 'error', text: `${title} failed: ${errorText(result)}` };
    }
    return { severity: 'info', text: success };
}

export function isUpToDate(output: string): boolean {
    return /already up[ -]to[ -]date|current branch .* is up to date/i.test(output);
}

/** "2 commits pulled", "Already up to date", "Updated" (count unknown). */
export function pullSuccessText(output: string, behindBefore: number | undefined): string {
    if (isUpToDate(output)) {
        return 'Already up to date';
    }
    return behindBefore && behindBefore > 0 ? `${plural(behindBefore, 'commit')} pulled` : 'Updated';
}

/** Update Project over several repositories: one line per repository, worst severity wins. */
export function combineMessages(messages: readonly { readonly repo: string; readonly message: ResultMessage }[]): ResultMessage {
    if (messages.length === 1) {
        return messages[0].message;
    }
    const rank: Record<ResultSeverity, number> = { info: 0, warning: 1, error: 2 };
    let severity: ResultSeverity = 'info';
    for (const { message } of messages) {
        if (rank[message.severity] > rank[severity]) {
            severity = message.severity;
        }
    }
    return { severity, text: messages.map(({ repo, message }) => `${repo}: ${message.text}`).join('\n') };
}
