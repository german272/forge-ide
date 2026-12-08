/**
 * Where the per-hunk "include in commit" checkbox goes on the modified (working copy) side of a diff.
 * Pure logic; hunks follow `git diff -U0` numbering (see GitHunk).
 */

export interface HunkPosition {
    readonly id: string;
    readonly newStart: number;
    readonly newLines: number;
}

export interface HunkAnchor {
    readonly hunkId: string;
    /** 1-based line of the modified side the checkbox is shown at. */
    readonly line: number;
}

/**
 * The hunk's first line; for a pure deletion (newLines 0, newStart = the line after which lines were
 * removed) the line after it. Clamped to the document.
 */
export function hunkAnchorLine(hunk: HunkPosition, lineCount: number): number {
    const line = hunk.newLines > 0 ? hunk.newStart : hunk.newStart + 1;
    return Math.min(Math.max(1, line), Math.max(1, lineCount));
}

/**
 * Anchors of all hunks, one checkbox per line: when two hunks land on the same line (a deletion right
 * before a change, or several at the end of the file) the later one moves to the next free line, or to
 * the previous free one at the end of the document.
 */
export function layoutHunkAnchors(hunks: readonly HunkPosition[], lineCount: number): HunkAnchor[] {
    const maxLine = Math.max(1, lineCount);
    const used = new Set<number>();
    const anchors: HunkAnchor[] = [];
    const sorted = [...hunks].sort((a, b) => hunkAnchorLine(a, maxLine) - hunkAnchorLine(b, maxLine));
    for (const hunk of sorted) {
        let line = hunkAnchorLine(hunk, maxLine);
        while (used.has(line) && line < maxLine) {
            line++;
        }
        while (used.has(line) && line > 1) {
            line--;
        }
        if (used.has(line)) {
            // More hunks than lines: cannot happen for a real diff; skip rather than overlap.
            continue;
        }
        used.add(line);
        anchors.push({ hunkId: hunk.id, line });
    }
    return anchors;
}
