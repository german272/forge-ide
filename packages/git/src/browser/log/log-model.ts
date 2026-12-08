import type { GitGraphRow, GitLogCommit, GitLogFilter, GitLogPage } from '../../common/git-advanced-protocol.js';

/**
 * Pure logic of the Log view (no DOM, unit-tested): the loaded rows and their multi-selection, the
 * filter bar → GitLogFilter, date labels.
 */

// ---------------------------------------------------------------------------------------------------------
// Rows and selection

export type SelectMode = 'replace' | 'toggle' | 'range';

export class LogListModel {

    commits: GitLogCommit[] = [];
    graph: GitGraphRow[] = [];
    maxColumns = 0;
    nextCursor: string | undefined;
    /** Focused row (keyboard cursor, details panel). */
    focus: string | undefined;
    /** Start of a Shift range. */
    anchor: string | undefined;
    protected readonly selected = new Set<string>();
    protected readonly rowIndex = new Map<string, number>();

    get count(): number {
        return this.commits.length;
    }

    get hasMore(): boolean {
        return this.nextCursor !== undefined;
    }

    get selectionSize(): number {
        return this.selected.size;
    }

    /** A first page: replaces the rows; the selection keeps the commits that are still listed. */
    reset(page: GitLogPage): void {
        this.commits = [];
        this.graph = [];
        this.rowIndex.clear();
        this.maxColumns = 0;
        this.append(page);
        for (const oid of [...this.selected]) {
            if (!this.rowIndex.has(oid)) {
                this.selected.delete(oid);
            }
        }
        if (this.focus !== undefined && !this.rowIndex.has(this.focus)) {
            this.focus = undefined;
        }
        if (this.anchor !== undefined && !this.rowIndex.has(this.anchor)) {
            this.anchor = this.focus;
        }
    }

    append(page: GitLogPage): void {
        for (let i = 0; i < page.commits.length; i++) {
            const commit = page.commits[i];
            if (this.rowIndex.has(commit.oid)) {
                continue;
            }
            this.rowIndex.set(commit.oid, this.commits.length);
            this.commits.push(commit);
            this.graph.push(page.graph[i] ?? { column: 0, color: 0, segments: [] });
        }
        this.maxColumns = Math.max(this.maxColumns, page.maxColumns);
        this.nextCursor = page.nextCursor;
    }

    clearSelection(): void {
        this.selected.clear();
        this.focus = undefined;
        this.anchor = undefined;
    }

    indexOf(oid: string | undefined): number {
        return oid === undefined ? -1 : this.rowIndex.get(oid) ?? -1;
    }

    /** Index of a full id or an unambiguous prefix (≥ 4 chars). */
    find(oid: string): number {
        const exact = this.indexOf(oid);
        if (exact >= 0 || oid.length < 4) {
            return exact;
        }
        const prefix = oid.toLowerCase();
        return this.commits.findIndex(commit => commit.oid.startsWith(prefix));
    }

    isSelected(index: number): boolean {
        const commit = this.commits[index];
        return !!commit && this.selected.has(commit.oid);
    }

    get focusIndex(): number {
        return this.indexOf(this.focus);
    }

    select(index: number, mode: SelectMode = 'replace'): void {
        const commit = this.commits[index];
        if (!commit) {
            return;
        }
        if (mode === 'toggle') {
            if (this.selected.has(commit.oid)) {
                this.selected.delete(commit.oid);
            } else {
                this.selected.add(commit.oid);
            }
            this.anchor = commit.oid;
        } else if (mode === 'range') {
            const anchor = this.indexOf(this.anchor);
            const from = anchor >= 0 ? anchor : index;
            this.selected.clear();
            for (let i = Math.min(from, index); i <= Math.max(from, index); i++) {
                this.selected.add(this.commits[i].oid);
            }
            if (anchor < 0) {
                this.anchor = commit.oid;
            }
        } else {
            this.selected.clear();
            this.selected.add(commit.oid);
            this.anchor = commit.oid;
        }
        this.focus = commit.oid;
    }

    /** Arrow keys / Page keys: moves the focus (Shift extends the range). Returns the new index. */
    move(delta: number, extend: boolean): number {
        if (this.commits.length === 0) {
            return -1;
        }
        const current = this.focusIndex;
        const target = current < 0 ? (delta > 0 ? 0 : this.commits.length - 1) : Math.max(0, Math.min(this.commits.length - 1, current + delta));
        this.select(target, extend ? 'range' : 'replace');
        return target;
    }

    selectAll(): void {
        for (const commit of this.commits) {
            this.selected.add(commit.oid);
        }
        if (this.focus === undefined && this.commits.length > 0) {
            this.focus = this.commits[0].oid;
            this.anchor = this.focus;
        }
    }

    /** Selected commit ids in list order (newest first). */
    selectedOids(): string[] {
        if (this.selected.size === 0) {
            return [];
        }
        return [...this.selected].sort((a, b) => this.indexOf(a) - this.indexOf(b));
    }

    /** The commit of the details panel: the focused one if selected, else the only selected one. */
    get detailsCommit(): GitLogCommit | undefined {
        if (this.selected.size !== 1) {
            return undefined;
        }
        const [oid] = this.selected;
        return this.commits[this.indexOf(oid)];
    }
}

// ---------------------------------------------------------------------------------------------------------
// Filter bar

export type LogDateRange = 'any' | '24h' | '7d' | '30d';

export const DATE_RANGES: readonly { readonly value: LogDateRange; readonly label: string }[] = [
    { value: 'any', label: 'Any date' },
    { value: '24h', label: 'Last 24 hours' },
    { value: '7d', label: 'Last 7 days' },
    { value: '30d', label: 'Last 30 days' }
];

const DAY_MS = 24 * 60 * 60 * 1000;
const RANGE_MS: Readonly<Record<Exclude<LogDateRange, 'any'>, number>> = { '24h': DAY_MS, '7d': 7 * DAY_MS, '30d': 30 * DAY_MS };

export interface LogFilterState {
    /** Branch / ref name; undefined = all branches. */
    readonly branch?: string;
    readonly author: string;
    readonly date: LogDateRange;
    /** Comma-separated repository-relative paths. */
    readonly paths: string;
    /** Message text or a commit hash. */
    readonly search: string;
}

export const EMPTY_FILTER_STATE: LogFilterState = { author: '', date: 'any', paths: '', search: '' };

/** A search for at least 7 hex chars is tried as a hash first (then as text when nothing matches). */
export function looksLikeHash(search: string): boolean {
    return /^[0-9a-f]{7,64}$/i.test(search.trim());
}

/** The backend filter of the bar; `asHash` = the search is a hash lookup. */
export function toLogFilter(state: LogFilterState, now: number, asHash = false): GitLogFilter {
    const filter: { -readonly [K in keyof GitLogFilter]: GitLogFilter[K] } = {};
    const search = state.search.trim();
    if (asHash && search) {
        filter.hash = search;
        return filter;
    }
    if (state.branch) {
        filter.refs = [state.branch];
    }
    const author = state.author.trim();
    if (author) {
        filter.author = author;
    }
    if (state.date !== 'any') {
        filter.since = now - RANGE_MS[state.date];
    }
    const paths = state.paths.split(',').map(p => p.trim()).filter(Boolean);
    if (paths.length > 0) {
        filter.paths = paths;
    }
    if (search) {
        filter.text = search;
    }
    return filter;
}

export function isFiltered(state: LogFilterState): boolean {
    return !!state.branch || !!state.author.trim() || state.date !== 'any' || !!state.paths.trim() || !!state.search.trim();
}

// ---------------------------------------------------------------------------------------------------------
// Dates

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad(value: number): string {
    return String(value).padStart(2, '0');
}

function startOfDay(at: number): number {
    const date = new Date(at);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** "Today 14:05", "Yesterday 09:30", "3 Dec 2026 18:00" (local time). */
export function formatLogDate(at: number, now: number): string {
    const date = new Date(at);
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    const today = startOfDay(now);
    const day = startOfDay(at);
    if (day === today) {
        return `Today ${time}`;
    }
    if (day === startOfDay(today - DAY_MS / 2)) {
        return `Yesterday ${time}`;
    }
    return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()} ${time}`;
}

/** Full date for the details panel: "3 Dec 2026 18:00:07". */
export function formatFullDate(at: number): string {
    const date = new Date(at);
    return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
