/**
 * JetBrains-style speed search: typing in a focused tree highlights matching names and moves the
 * selection to the next match. Matching is case-insensitive: a plain substring first, otherwise
 * the query letters may jump to word starts ("usc" matches "UserService.ts", "us-ctl" style).
 */

export interface MatchRange {
    readonly start: number;
    /** Exclusive. */
    readonly end: number;
}

function isWordStart(text: string, index: number): boolean {
    if (index === 0) {
        return true;
    }
    const previous = text.charAt(index - 1);
    const current = text.charAt(index);
    if (previous === '.' || previous === '-' || previous === '_' || previous === ' ' || previous === '/') {
        return true;
    }
    const currentIsUpper = current !== current.toLowerCase();
    const previousIsLower = previous !== previous.toUpperCase();
    if (currentIsUpper && previousIsLower) {
        return true;
    }
    const isDigit = (char: string) => char >= '0' && char <= '9';
    return isDigit(current) && !isDigit(previous);
}

/** Ranges of `text` matched by `query`, or undefined when it does not match. Empty query: []. */
export function matchSpeedSearch(query: string, text: string): MatchRange[] | undefined {
    if (!query) {
        return [];
    }
    const lowerQuery = query.toLowerCase();
    const lowerText = text.toLowerCase();
    const index = lowerText.indexOf(lowerQuery);
    if (index >= 0) {
        return [{ start: index, end: index + lowerQuery.length }];
    }
    // Word-start matching: every query letter continues the current run or starts a new one at a word start.
    const ranges: { start: number; end: number }[] = [];
    let textIndex = 0;
    for (let queryIndex = 0; queryIndex < lowerQuery.length; queryIndex++) {
        const char = lowerQuery.charAt(queryIndex);
        const current = ranges[ranges.length - 1];
        if (current && current.end === textIndex && lowerText.charAt(textIndex) === char) {
            current.end++;
            textIndex++;
            continue;
        }
        let found = -1;
        for (let candidate = textIndex; candidate < lowerText.length; candidate++) {
            if (lowerText.charAt(candidate) === char && isWordStart(text, candidate)) {
                found = candidate;
                break;
            }
        }
        if (found < 0) {
            return undefined;
        }
        ranges.push({ start: found, end: found + 1 });
        textIndex = found + 1;
    }
    return ranges;
}

/**
 * Index of the next row whose label matches, searching from `from` in `direction` and wrapping
 * around. With `includeFrom` the row at `from` itself counts. -1 when nothing matches.
 */
export function findMatchingRow(count: number, labelAt: (index: number) => string, query: string,
    from: number, direction: 1 | -1, includeFrom: boolean): number {
    if (count === 0 || !query) {
        return -1;
    }
    const start = Math.min(Math.max(from, 0), count - 1);
    for (let step = includeFrom ? 0 : 1; step <= count; step++) {
        const index = ((start + direction * step) % count + count) % count;
        if (matchSpeedSearch(query, labelAt(index))) {
            return index;
        }
        if (step === count) {
            break;
        }
    }
    return -1;
}
