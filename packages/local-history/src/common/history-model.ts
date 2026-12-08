import type { LocalHistoryKind, LocalHistoryRevision } from './local-history-protocol.js';

/**
 * The on-disk model of Local History (pure, no I/O):
 * - one append-only journal per file (`files/<hh>/<pathHash>.jsonl`), a {@link HistoryRecord} per line;
 * - one journal of project labels (`labels.jsonl`), a {@link LabelRecord} per line;
 * - contents in content-addressed blobs (sha1 of the content), shared by every record that has that content.
 * A torn last line (a crash mid-append) or a foreign line is skipped when the journal is read.
 */

/** A file revision (one journal line). Short keys keep the journals small. */
export interface HistoryRecord {
    /** Epoch ms, strictly increasing within a journal (it is also the revision id). */
    readonly t: number;
    /** Absolute path of the file (guards against path-hash collisions). */
    readonly p: string;
    /** sha1 of the content (the blob name). */
    readonly b: string;
    /** Content size in bytes. */
    readonly s: number;
    readonly k: LocalHistoryKind;
    readonly l?: string;
    /** 1 when the content looks binary. */
    readonly bin?: 1;
}

/** A project label (Put Label…): a marker in the history of every file under `r`. */
export interface LabelRecord {
    readonly t: number;
    readonly l: string;
    /** Project root (absolute path). */
    readonly r: string;
}

/** Project label revisions have ids with this prefix; file revisions use their time. */
export const PROJECT_LABEL_ID_PREFIX = 'L';

/** A project label hides itself in a file whose own `label` record with the same text is this close in time. */
export const LABEL_MATCH_WINDOW_MS = 60_000;

const KINDS: ReadonlySet<string> = new Set<LocalHistoryKind>(['save', 'label', 'before-operation']);
const SHA1 = /^[0-9a-f]{40}$/;

export function serializeRecord(record: HistoryRecord | LabelRecord): string {
    return JSON.stringify(record) + '\n';
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

export function isHistoryRecord(value: unknown): value is HistoryRecord {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const record = value as Record<string, unknown>;
    return isFiniteNumber(record.t) && typeof record.p === 'string' && typeof record.b === 'string' && SHA1.test(record.b)
        && isFiniteNumber(record.s) && record.s >= 0 && typeof record.k === 'string' && KINDS.has(record.k)
        && (record.l === undefined || typeof record.l === 'string') && (record.bin === undefined || record.bin === 1);
}

export function isLabelRecord(value: unknown): value is LabelRecord {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const record = value as Record<string, unknown>;
    return isFiniteNumber(record.t) && typeof record.l === 'string' && typeof record.r === 'string';
}

function parseLines<T>(text: string, accept: (value: unknown) => value is T): T[] {
    const result: T[] = [];
    for (const line of text.split('\n')) {
        if (!line.trim()) {
            continue;
        }
        let value: unknown;
        try {
            value = JSON.parse(line);
        } catch {
            continue;
        }
        if (accept(value)) {
            result.push(value);
        }
    }
    return result;
}

/** The records of a file journal (of `path` only, when given), oldest first. */
export function parseRecords(text: string, path?: string): HistoryRecord[] {
    const records = parseLines(text, isHistoryRecord).filter(record => path === undefined || record.p === path);
    return records.sort((a, b) => a.t - b.t);
}

/** The project labels, oldest first. */
export function parseLabels(text: string): LabelRecord[] {
    return parseLines(text, isLabelRecord).sort((a, b) => a.t - b.t);
}

/** Time of a new record: now, but strictly after the previous record of the same journal. */
export function nextRecordTime(now: number, last: number | undefined): number {
    return last !== undefined && now <= last ? last + 1 : now;
}

/**
 * Whether a snapshot adds a record: new content always does; the same content as the last record only
 * when it carries a new label (a «Before Checkout» marker), never for a plain save.
 */
export function shouldAppend(last: HistoryRecord | undefined, blob: string, kind: LocalHistoryKind, label: string | undefined): boolean {
    if (!last || last.b !== blob) {
        return true;
    }
    return kind !== 'save' && label !== undefined && last.l !== label;
}

/** `path` is `root` or inside it. */
export function isUnderRoot(path: string, root: string): boolean {
    const base = root.length > 1 && root.endsWith('/') ? root.slice(0, -1) : root;
    return path === base || path.startsWith(base === '/' ? '/' : base + '/');
}

function fileRevision(record: HistoryRecord): LocalHistoryRevision {
    return {
        id: String(record.t),
        time: record.t,
        kind: record.k,
        label: record.l,
        size: record.s,
        binary: record.bin === 1 ? true : undefined,
        hasContent: true
    };
}

/** The latest record at or before `time` (records oldest first). */
export function recordAtTime(records: readonly HistoryRecord[], time: number): HistoryRecord | undefined {
    let found: HistoryRecord | undefined;
    for (const record of records) {
        if (record.t > time) {
            break;
        }
        found = record;
    }
    return found;
}

function projectLabelsOf(path: string, records: readonly HistoryRecord[], labels: readonly LabelRecord[]): LabelRecord[] {
    return labels.filter(label => isUnderRoot(path, label.r) && !records.some(record =>
        record.k === 'label' && record.l === label.l && Math.abs(record.t - label.t) <= LABEL_MATCH_WINDOW_MS));
}

/**
 * The history of `path`: its records and the labels of the projects that contain it, newest first.
 * A project label shows the content the file had at that time (its latest earlier record).
 */
export function buildHistory(path: string, records: readonly HistoryRecord[], labels: readonly LabelRecord[]): LocalHistoryRevision[] {
    const revisions = records.map(fileRevision);
    for (const label of projectLabelsOf(path, records, labels)) {
        const content = recordAtTime(records, label.t);
        revisions.push({
            id: PROJECT_LABEL_ID_PREFIX + label.t,
            time: label.t,
            kind: 'label',
            label: label.l,
            size: content?.s,
            binary: content?.bin === 1 ? true : undefined,
            hasContent: !!content
        });
    }
    // Newest first; at the same time a file record goes before a project label.
    return revisions.sort((a, b) => b.time - a.time || (a.id.startsWith(PROJECT_LABEL_ID_PREFIX) ? 1 : 0) - (b.id.startsWith(PROJECT_LABEL_ID_PREFIX) ? 1 : 0));
}

/** The record holding the content of a revision id (see {@link buildHistory}); undefined if unknown. */
export function resolveRevision(path: string, records: readonly HistoryRecord[], labels: readonly LabelRecord[], id: string): HistoryRecord | undefined {
    if (id.startsWith(PROJECT_LABEL_ID_PREFIX)) {
        const time = Number(id.slice(PROJECT_LABEL_ID_PREFIX.length));
        const label = labels.find(candidate => candidate.t === time && isUnderRoot(path, candidate.r));
        return label ? recordAtTime(records, label.t) : undefined;
    }
    const time = Number(id);
    return Number.isFinite(time) ? records.find(record => record.t === time) : undefined;
}
