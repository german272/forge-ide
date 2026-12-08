import type { LocalHistoryRevision } from './local-history-protocol.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad(value: number): string {
    return value < 10 ? `0${value}` : String(value);
}

function startOfDay(date: Date): number {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** «Today 14:32:05», «Yesterday 09:01:00», «Dec 5 14:32», «Dec 5, 2025 14:32» (local time). */
export function formatRevisionTime(time: number, now: number): string {
    const date = new Date(time);
    const today = new Date(now);
    const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    const days = Math.round((startOfDay(today) - startOfDay(date)) / (24 * 60 * 60 * 1000));
    if (days === 0) {
        return `Today ${clock}:${pad(date.getSeconds())}`;
    }
    if (days === 1) {
        return `Yesterday ${clock}:${pad(date.getSeconds())}`;
    }
    const day = `${MONTHS[date.getMonth()]} ${date.getDate()}`;
    return date.getFullYear() === today.getFullYear() ? `${day} ${clock}` : `${day}, ${date.getFullYear()} ${clock}`;
}

/** The text after the time in a revision row: the label, or nothing for a plain save. */
export function revisionLabel(revision: LocalHistoryRevision): string {
    return revision.label ?? '';
}

/** Query of a `forge-local-history:` URI. */
export function revisionQuery(revisionId: string): string {
    return `rev=${encodeURIComponent(revisionId)}`;
}

/** The revision id of a `forge-local-history:` URI query; undefined if it has none. */
export function revisionIdOfQuery(query: string): string | undefined {
    for (const part of query.split('&')) {
        const [key, value] = part.split('=');
        if (key === 'rev' && value) {
            try {
                return decodeURIComponent(value);
            } catch {
                return undefined;
            }
        }
    }
    return undefined;
}

/** Next selection in a list of `count` rows after a key press (-1 = nothing selected). */
export function moveSelection(current: number, count: number, key: 'up' | 'down' | 'home' | 'end' | 'pageUp' | 'pageDown', page: number): number {
    if (count === 0) {
        return -1;
    }
    const step = Math.max(1, page);
    switch (key) {
        case 'up': return Math.max(0, current - 1);
        case 'down': return Math.min(count - 1, current + 1);
        case 'home': return 0;
        case 'end': return count - 1;
        case 'pageUp': return Math.max(0, current - step);
        case 'pageDown': return Math.min(count - 1, Math.max(0, current) + step);
    }
}
