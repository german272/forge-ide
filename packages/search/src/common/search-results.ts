import type { FileMatches, LineMatch } from './search-protocol.js';

/** How many matches the popup lists; the Find window gets them all. */
export const POPUP_RESULT_LIMIT = 1000;

export interface ResultRow {
    readonly file: FileMatches;
    readonly match: LineMatch;
    /** Index of the match in `file.matches`. */
    readonly matchIndex: number;
}

/**
 * Results of one search as they stream in: files in arrival order, flattened into one row per
 * match for the popup list. Appending is O(batch), so streaming thousands of files stays cheap.
 */
export class ResultSet {

    protected readonly fileList: FileMatches[] = [];
    protected readonly rowList: ResultRow[] = [];
    protected readonly seen = new Set<string>();
    protected matchTotal = 0;

    constructor(readonly rowLimit = Number.MAX_SAFE_INTEGER) { }

    /** Adds files; a file already present (e.g. found in an unsaved buffer) is ignored. Returns added matches. */
    add(files: readonly FileMatches[]): number {
        let added = 0;
        for (const file of files) {
            if (this.seen.has(file.fileUri) || file.matches.length === 0) {
                continue;
            }
            this.seen.add(file.fileUri);
            this.fileList.push(file);
            this.matchTotal += file.matches.length;
            added += file.matches.length;
            for (let index = 0; index < file.matches.length && this.rowList.length < this.rowLimit; index++) {
                this.rowList.push({ file, match: file.matches[index], matchIndex: index });
            }
        }
        return added;
    }

    has(fileUri: string): boolean {
        return this.seen.has(fileUri);
    }

    get files(): readonly FileMatches[] {
        return this.fileList;
    }

    get rows(): readonly ResultRow[] {
        return this.rowList;
    }

    get matchCount(): number {
        return this.matchTotal;
    }

    get fileCount(): number {
        return this.fileList.length;
    }

    /** More matches exist than rows are listed. */
    get overLimit(): boolean {
        return this.matchTotal > this.rowLimit;
    }
}

function plural(count: number, one: string, many: string): string {
    return `${count} ${count === 1 ? one : many}`;
}

/** "120 matches in 34 files"; past the limit "1000+ matches in 34+ files". */
export function counterText(matches: number, files: number, truncated: boolean, limit = POPUP_RESULT_LIMIT): string {
    if (truncated || matches > limit) {
        return `${limit}+ matches in ${files}+ ${files === 1 ? 'file' : 'files'}`;
    }
    if (matches === 0) {
        return 'No matches';
    }
    return `${plural(matches, 'match', 'matches')} in ${plural(files, 'file', 'files')}`;
}

export interface RowText {
    readonly text: string;
    readonly highlightStart: number;
    readonly highlightEnd: number;
}

/** Line text for a result row: leading whitespace trimmed, highlight shifted accordingly. */
export function rowText(match: LineMatch): RowText {
    const preview = match.preview;
    const indent = preview.length - preview.trimStart().length;
    const cut = Math.min(indent, match.previewColumn);
    const start = match.previewColumn - cut;
    return { text: preview.substring(cut), highlightStart: start, highlightEnd: Math.min(start + match.length, preview.length - cut) };
}

/** Next selectable index for ↑/↓, clamped. */
export function moveSelection(current: number, delta: number, count: number): number {
    if (count === 0) {
        return -1;
    }
    if (current < 0) {
        return delta > 0 ? 0 : count - 1;
    }
    return Math.max(0, Math.min(count - 1, current + delta));
}
