/**
 * Pure formatting for the Recent Projects popup: relative time, the two-letter avatar
 * abbreviation, `~` in paths and the search filter. No Theia / DOM imports (unit-tested).
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function plural(count: number, unit: string): string {
    return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

function startOfLocalDay(epochMs: number): number {
    const date = new Date(epochMs);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
}

/**
 * "now", "5 minutes ago", "2 hours ago" (same day), "yesterday", "3 days ago", "a week ago",
 * "3 weeks ago", "a month ago", "5 months ago", "a year ago", "2 years ago".
 * Days are counted in local calendar days, so 23:50 yesterday is "yesterday" at 00:10 today.
 */
export function relativeTime(then: number, now: number): string {
    const diff = now - then;
    if (diff < MINUTE) {
        return 'now';
    }
    // Math.round absorbs the 23/25-hour days of daylight saving changes.
    const days = Math.round((startOfLocalDay(now) - startOfLocalDay(then)) / DAY);
    if (days <= 0) {
        return diff < HOUR ? plural(Math.floor(diff / MINUTE), 'minute') : plural(Math.floor(diff / HOUR), 'hour');
    }
    if (days === 1) {
        return 'yesterday';
    }
    if (days < 7) {
        return `${days} days ago`;
    }
    if (days < 14) {
        return 'a week ago';
    }
    if (days < 30) {
        return `${Math.floor(days / 7)} weeks ago`;
    }
    if (days < 60) {
        return 'a month ago';
    }
    if (days < 365) {
        return `${Math.floor(days / 30)} months ago`;
    }
    if (days < 730) {
        return 'a year ago';
    }
    return `${Math.floor(days / 365)} years ago`;
}

/**
 * Two-letter avatar text: initials of the first two words (`shop-api` → SA, `myProject` → MP),
 * or the first two characters of a single word (`infra` → IN).
 */
export function projectAbbreviation(name: string): string {
    const words = name
        .split(/[^\p{L}\p{N}]+|(?<=[\p{Ll}\p{N}])(?=\p{Lu})/u)
        .filter(word => word.length > 0);
    if (words.length === 0) {
        return '?';
    }
    const letters = words.length >= 2
        ? Array.from(words[0])[0] + Array.from(words[1])[0]
        : Array.from(words[0]).slice(0, 2).join('');
    return letters.toUpperCase();
}

/** `/Users/me/dev/app` → `~/dev/app` when `home` is `/Users/me`. Other paths are unchanged. */
export function tildePath(path: string, home: string | undefined): string {
    if (!home) {
        return path;
    }
    const base = home.length > 1 ? home.replace(/\/+$/, '') : home;
    if (path === base) {
        return '~';
    }
    if (base !== '/' && path.startsWith(base + '/')) {
        return '~' + path.slice(base.length);
    }
    return path;
}

/** Case-insensitive substring match on the name or the path (full or with `~`). Empty query matches all. */
export function matchesProjectQuery(query: string, name: string, path: string, home: string | undefined): boolean {
    const needle = query.trim().toLowerCase();
    if (!needle) {
        return true;
    }
    return name.toLowerCase().includes(needle)
        || path.toLowerCase().includes(needle)
        || tildePath(path, home).toLowerCase().includes(needle);
}
