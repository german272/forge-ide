/**
 * Line model of the Git Console (pure, no Theia imports). Every command becomes a header row (time,
 * command line, exit code / duration) followed by its output split into lines, so the view is a
 * fixed-row-height virtualized list. Output arrives in chunks: a line is completed at '\n', and a
 * '\r' (git's progress "Receiving objects: 45%") overwrites the line like a terminal does.
 */
import type { GitConsoleEntry, GitConsoleSnapshotItem, GitConsoleUpdate } from '../../common/git-protocol.js';

/** Same as the backend's ring buffer. */
export const MAX_CONSOLE_ENTRIES = 1000;
/** Output lines kept per command; the rest is replaced by one "… N more lines" row. */
export const MAX_LINES_PER_ENTRY = 2000;
/** Characters shown per line. */
export const MAX_LINE_CHARS = 1000;

export type ConsoleStream = 'stdout' | 'stderr';

export interface ConsoleOutputLine {
    readonly stream: ConsoleStream;
    readonly text: string;
}

export interface ConsoleEntryState {
    readonly entry: GitConsoleEntry;
    readonly lines: ConsoleOutputLine[];
    /** Unfinished last line per stream. */
    readonly partial: { stdout: string; stderr: string };
    /** Lines dropped past MAX_LINES_PER_ENTRY. */
    dropped: number;
    exitCode?: number;
    durationMs?: number;
}

export type ConsoleRow =
    | { readonly kind: 'header'; readonly state: ConsoleEntryState }
    | { readonly kind: 'output'; readonly state: ConsoleEntryState; readonly stream: ConsoleStream; readonly text: string }
    | { readonly kind: 'more'; readonly state: ConsoleEntryState; readonly count: number };

function clipLine(text: string): string {
    return text.length > MAX_LINE_CHARS ? `${text.substring(0, MAX_LINE_CHARS)}…` : text;
}

/** What a terminal shows for a line containing '\r': the text after the last non-empty carriage return. */
export function resolveCarriageReturns(line: string): string {
    if (!line.includes('\r')) {
        return line;
    }
    const parts = line.split('\r').filter(part => part.length > 0);
    return parts.length > 0 ? parts[parts.length - 1] : '';
}

export class ConsoleModel {

    protected readonly entries = new Map<number, ConsoleEntryState>();
    protected order: number[] = [];
    protected cachedRows: ConsoleRow[] | undefined;
    protected cachedWithBackground = true;
    /** Entries with an id up to this one were cleared by the user: late events for them are ignored. */
    protected clearedUpTo = -1;
    /** Increases with every change (the view re-renders when it differs). */
    version = 0;

    constructor(protected readonly maxEntries = MAX_CONSOLE_ENTRIES) { }

    get size(): number {
        return this.order.length;
    }

    get(entryId: number): ConsoleEntryState | undefined {
        return this.entries.get(entryId);
    }

    /** The history from GetConsole, merged with live entries that arrived meanwhile (by id). */
    load(snapshot: readonly GitConsoleSnapshotItem[]): void {
        for (const item of snapshot) {
            if (item.entry.id <= this.clearedUpTo || this.entries.has(item.entry.id)) {
                continue;
            }
            const state = this.createState(item.entry);
            if (item.output) {
                this.appendText(state, 'stdout', item.output);
                this.flushPartial(state);
            }
            state.exitCode = item.exitCode;
            state.durationMs = item.durationMs;
            this.entries.set(item.entry.id, state);
            this.order.push(item.entry.id);
        }
        this.order.sort((a, b) => a - b);
        this.trim();
        this.changed();
    }

    addEntry(entry: GitConsoleEntry): void {
        if (entry.id <= this.clearedUpTo || this.entries.has(entry.id)) {
            return;
        }
        this.entries.set(entry.id, this.createState(entry));
        const last = this.order[this.order.length - 1];
        this.order.push(entry.id);
        if (last !== undefined && last > entry.id) {
            this.order.sort((a, b) => a - b);
        }
        this.trim();
        this.changed();
    }

    /** false when the entry is unknown (cleared or never seen). */
    applyUpdate(update: GitConsoleUpdate): boolean {
        const state = this.entries.get(update.entryId);
        if (!state) {
            return false;
        }
        if (update.append && update.append.text) {
            this.appendText(state, update.append.stream, update.append.text);
        }
        if (update.exitCode !== undefined) {
            state.exitCode = update.exitCode;
            this.flushPartial(state);
        }
        if (update.durationMs !== undefined) {
            state.durationMs = update.durationMs;
        }
        this.changed();
        return true;
    }

    clear(): void {
        const last = this.order[this.order.length - 1];
        if (last !== undefined) {
            this.clearedUpTo = Math.max(this.clearedUpTo, last);
        }
        this.entries.clear();
        this.order = [];
        this.changed();
    }

    /** Flattened rows, cached until the next change. Without `showBackground` the background commands are left out. */
    rows(showBackground = true): readonly ConsoleRow[] {
        if (this.cachedRows && this.cachedWithBackground === showBackground) {
            return this.cachedRows;
        }
        const rows: ConsoleRow[] = [];
        for (const id of this.order) {
            const state = this.entries.get(id);
            if (!state || (!showBackground && state.entry.background)) {
                continue;
            }
            rows.push({ kind: 'header', state });
            if (state.entry.background) {
                continue;
            }
            for (const line of state.lines) {
                rows.push({ kind: 'output', state, stream: line.stream, text: line.text });
            }
            for (const stream of ['stdout', 'stderr'] as const) {
                const partial = resolveCarriageReturns(state.partial[stream]);
                if (partial) {
                    rows.push({ kind: 'output', state, stream, text: clipLine(partial) });
                }
            }
            if (state.dropped > 0) {
                rows.push({ kind: 'more', state, count: state.dropped });
            }
        }
        this.cachedRows = rows;
        this.cachedWithBackground = showBackground;
        return rows;
    }

    protected createState(entry: GitConsoleEntry): ConsoleEntryState {
        return { entry, lines: [], partial: { stdout: '', stderr: '' }, dropped: 0 };
    }

    protected appendText(state: ConsoleEntryState, stream: ConsoleStream, text: string): void {
        if (state.entry.background) {
            return;
        }
        const pieces = (state.partial[stream] + text.replace(/\r\n/g, '\n')).split('\n');
        state.partial[stream] = pieces.pop() ?? '';
        for (const piece of pieces) {
            this.pushLine(state, stream, resolveCarriageReturns(piece));
        }
    }

    protected flushPartial(state: ConsoleEntryState): void {
        for (const stream of ['stdout', 'stderr'] as const) {
            const rest = resolveCarriageReturns(state.partial[stream]);
            state.partial[stream] = '';
            if (rest) {
                this.pushLine(state, stream, rest);
            }
        }
    }

    protected pushLine(state: ConsoleEntryState, stream: ConsoleStream, text: string): void {
        if (state.lines.length >= MAX_LINES_PER_ENTRY) {
            state.dropped++;
            return;
        }
        state.lines.push({ stream, text: clipLine(text) });
    }

    protected trim(): void {
        while (this.order.length > this.maxEntries) {
            const id = this.order.shift();
            if (id !== undefined) {
                this.entries.delete(id);
            }
        }
    }

    protected changed(): void {
        this.cachedRows = undefined;
        this.version++;
    }
}

function pad(value: number, length = 2): string {
    return String(value).padStart(length, '0');
}

/** "14:03:27" (local time). */
export function formatClock(at: number): string {
    const date = new Date(at);
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** "350 ms", "2.4 s", "1 min 5 s". */
export function formatDuration(ms: number): string {
    if (ms < 1000) {
        return `${Math.round(ms)} ms`;
    }
    if (ms < 60_000) {
        return `${(ms / 1000).toFixed(1)} s`;
    }
    const seconds = Math.round(ms / 1000);
    return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** Right side of a header row: "running…", "120 ms", "exit 1 · 2.4 s". */
export function entryStatusText(state: ConsoleEntryState): string {
    if (state.exitCode === undefined) {
        return 'running…';
    }
    const duration = state.durationMs !== undefined ? formatDuration(state.durationMs) : '';
    if (state.exitCode === 0) {
        return duration;
    }
    return duration ? `exit ${state.exitCode} · ${duration}` : `exit ${state.exitCode}`;
}
