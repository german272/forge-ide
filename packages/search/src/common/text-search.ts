import type { LineMatch } from './search-protocol.js';

export interface QueryFlags {
    readonly matchCase: boolean;
    readonly wholeWord: boolean;
    readonly regex: boolean;
}

/** Lines longer than this are shown as a window around the match (like the ripgrep backend does). */
export const MAX_PREVIEW_LENGTH = 300;
const PREVIEW_PREFIX = 25;
const PREVIEW_SUFFIX = 70;

export function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\\-/#]/g, '\\$&');
}

const WORD_CHAR = /\w/;

/** The regular expression a query searches with, or an error message for an invalid pattern. */
export function buildSearchRegExp(text: string, flags: QueryFlags): RegExp | string {
    if (text.length === 0) {
        return 'Empty query';
    }
    let source = flags.regex ? text : escapeRegExp(text);
    if (flags.wholeWord) {
        // Like ripgrep's -w for plain text: word boundaries only where the query starts/ends with a word char.
        const startsWithWord = flags.regex || WORD_CHAR.test(text.charAt(0));
        const endsWithWord = flags.regex || WORD_CHAR.test(text.charAt(text.length - 1));
        source = `${startsWithWord ? '\\b' : ''}(?:${source})${endsWithWord ? '\\b' : ''}`;
    }
    try {
        return new RegExp(source, flags.matchCase ? 'gmu' : 'gimu');
    } catch {
        try {
            // Patterns valid without the unicode flag (e.g. `\-`) still work.
            return new RegExp(source, flags.matchCase ? 'gm' : 'gim');
        } catch (error) {
            return error instanceof Error ? error.message : 'Invalid regular expression';
        }
    }
}

/** Offsets where every line starts. */
export function lineStarts(text: string): number[] {
    const starts = [0];
    for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) {
        starts.push(index + 1);
    }
    return starts;
}

/** 0-based line containing `offset`. */
export function lineOfOffset(starts: readonly number[], offset: number): number {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (starts[mid] <= offset) {
            low = mid;
        } else {
            high = mid - 1;
        }
    }
    return low;
}

/** Preview text of a line for a match at `column`, trimming very long lines around the match. */
export function linePreview(lineText: string, column: number, length: number): { preview: string; previewColumn: number } {
    const text = lineText.replace(/\s+$/, '');
    if (text.length <= MAX_PREVIEW_LENGTH) {
        return { preview: text, previewColumn: column };
    }
    const start = Math.max(column - PREVIEW_PREFIX, 0);
    const prefix = start > 0 ? '…' : '';
    const preview = prefix + text.substring(start, column + length + PREVIEW_SUFFIX);
    return { preview, previewColumn: column - start + prefix.length };
}

export interface TextOccurrence {
    /** Offsets in the text. */
    readonly start: number;
    readonly end: number;
    /** The full match and its groups, for `$1` replacements. */
    readonly groups: readonly (string | undefined)[];
    readonly named?: Readonly<Record<string, string | undefined>>;
}

/**
 * All occurrences of a regular expression in a text. Matches never span lines (like the ripgrep
 * backend without --multiline); empty matches are skipped.
 */
export function findOccurrences(text: string, regex: RegExp, limit = Number.MAX_SAFE_INTEGER): TextOccurrence[] {
    const result: TextOccurrence[] = [];
    const re = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : regex.flags + 'g');
    let match: RegExpExecArray | null;
    while (result.length < limit && (match = re.exec(text)) !== null) {
        if (match[0].length === 0) {
            re.lastIndex = match.index + 1;
            continue;
        }
        const newline = match[0].indexOf('\n');
        if (newline !== -1) {
            // Keep the part on the first line only; continue after it.
            if (newline === 0) {
                re.lastIndex = match.index + 1;
                continue;
            }
        }
        const end = newline === -1 ? match.index + match[0].length : match.index + newline;
        result.push({ start: match.index, end, groups: Array.from(match), named: match.groups ? { ...match.groups } : undefined });
    }
    return result;
}

/** Matches of a query in a text buffer (unsaved editors), in the same shape the backend returns. */
export function findLineMatches(text: string, regex: RegExp, limit?: number): LineMatch[] {
    const starts = lineStarts(text);
    return findOccurrences(text, regex, limit).map(occurrence => {
        const lineIndex = lineOfOffset(starts, occurrence.start);
        const lineStart = starts[lineIndex];
        const lineEnd = lineIndex + 1 < starts.length ? starts[lineIndex + 1] - 1 : text.length;
        const lineText = text.substring(lineStart, lineEnd).replace(/\r$/, '');
        const column = occurrence.start - lineStart;
        const length = occurrence.end - occurrence.start;
        return { line: lineIndex + 1, column, length, ...linePreview(lineText, column, length) };
    });
}
