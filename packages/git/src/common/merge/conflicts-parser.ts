import type { GitConflictSideState } from '../git-advanced-protocol.js';

/** One unmerged path of `git ls-files -u -z`: the index stages present (1 base, 2 ours, 3 theirs). */
export interface UnmergedEntry {
    readonly path: string;
    /** Blob ids by stage (1, 2, 3); absent stages are missing. */
    readonly stages: { readonly [stage: number]: { readonly oid: string; readonly mode: string } | undefined };
}

/** Parses `git ls-files -u -z` ("<mode> <oid> <stage>\t<path>\0" per stage), paths in first-seen order. */
export function parseUnmerged(output: string): UnmergedEntry[] {
    const byPath = new Map<string, { path: string; stages: { [stage: number]: { oid: string; mode: string } } }>();
    for (const record of output.split('\0')) {
        if (!record) {
            continue;
        }
        const tab = record.indexOf('\t');
        if (tab < 0) {
            continue;
        }
        const [mode, oid, stageText] = record.substring(0, tab).split(' ');
        const path = record.substring(tab + 1);
        const stage = Number(stageText);
        if (!path || !oid || !(stage >= 1 && stage <= 3)) {
            continue;
        }
        let entry = byPath.get(path);
        if (!entry) {
            entry = { path, stages: {} };
            byPath.set(path, entry);
        }
        entry.stages[stage] = { oid, mode };
    }
    return [...byPath.values()];
}

/** What a side did to the file: no stage = deleted; a stage without a base = added; else modified. */
export function sideState(entry: UnmergedEntry, side: 'ours' | 'theirs'): GitConflictSideState {
    const stage = entry.stages[side === 'ours' ? 2 : 3];
    if (!stage) {
        return 'deleted';
    }
    return entry.stages[1] ? 'modified' : 'added';
}

/** A gitlink (submodule) on any stage: never merged as text. */
export function isSubmoduleConflict(entry: UnmergedEntry): boolean {
    return [1, 2, 3].some(stage => entry.stages[stage]?.mode === '160000');
}

/**
 * The name of what is being merged from the first line of MERGE_MSG: "Merge branch 'feature' into main",
 * "Merge remote-tracking branch 'origin/x'", "Merge tag 'v1'", "Merge commit 'abc123'". undefined when the
 * message has another form.
 */
export function mergeSourceName(mergeMessage: string): string | undefined {
    const firstLine = mergeMessage.split(/\r?\n/, 1)[0] ?? '';
    const match = /^Merge (?:remote-tracking )?(?:branch|branches|tag|commit) '([^']+)'/.exec(firstLine);
    return match ? match[1] : undefined;
}

/** "abc1234 Subject" (subject cut at 60 characters). */
export function commitLabel(shortOid: string, subject: string | undefined): string {
    const text = (subject ?? '').trim();
    if (!text) {
        return shortOid;
    }
    return `${shortOid} ${text.length > 60 ? `${text.substring(0, 59)}…` : text}`;
}
