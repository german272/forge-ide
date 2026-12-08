import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import * as zlib from 'zlib';
import { KeyedMutex, mapLimit } from '../../common/async-util.js';
import {
    buildHistory, HistoryRecord, LabelRecord, nextRecordTime, parseLabels, parseRecords, resolveRevision, serializeRecord, shouldAppend
} from '../../common/history-model.js';
import type { LocalHistoryKind, LocalHistoryRevision } from '../../common/local-history-protocol.js';
import { selectRetained } from '../../common/retention.js';
import { isIgnoredPath, LocalHistoryLimits, looksBinary, withinSizeLimit } from '../../common/snapshot-policy.js';
import { DirMaker, isNotFound, listDir, readIfExists, sha1, TEMP_SUFFIX, writeFileAtomic } from './fs-util.js';

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

const JOURNAL_SUFFIX = '.jsonl';
const BLOB_SUFFIX = '.gz';
const LABELS_KEY = 'labels';

/** `<FORGE_HOME or ~/.forge>/local-history`. */
export function defaultLocalHistoryDir(): string {
    return path.join(process.env.FORGE_HOME || path.join(os.homedir(), '.forge'), 'local-history');
}

export interface LocalHistoryStoreOptions {
    /** Store folder (default {@link defaultLocalHistoryDir}). */
    readonly dir?: string;
    readonly now?: () => number;
    readonly maxAgeMs?: number;
    readonly maxTotalBytes?: number;
    readonly maxFileBytes?: number;
    readonly maxBinaryBytes?: number;
    readonly concurrency?: number;
    readonly orphanGraceMs?: number;
}

export interface SnapshotOptions {
    readonly kind?: LocalHistoryKind;
    readonly label?: string;
}

export interface CleanupResult {
    readonly droppedRecords: number;
    readonly droppedLabels: number;
    readonly deletedBlobs: number;
    /** Bytes of the blobs that stay. */
    readonly totalBytes: number;
}

export interface RevisionContent {
    readonly record: HistoryRecord;
    readonly bytes: Buffer;
}

interface ScannedRecord {
    readonly journal: string;
    readonly record: HistoryRecord;
}

/**
 * Local History on disk (Theia-free):
 * - `blobs/<h2>/<sha1>.gz`: contents, gzipped, written once (temp file + rename) and shared by revisions;
 * - `files/<h2>/<sha1 of path>.jsonl`: an append-only journal of revisions per file;
 * - `labels.jsonl`: project labels.
 * Appends to and rewrites of one journal are serialized; a torn line after a crash is skipped on read.
 * Snapshots never throw: a file that cannot be read is skipped.
 */
export class LocalHistoryStore {

    readonly dir: string;
    protected readonly now: () => number;
    protected readonly mutex = new KeyedMutex();
    protected readonly dirs = new DirMaker();
    /** The last record of each journal touched in this session (null: the journal is empty). */
    protected readonly lastRecords = new Map<string, HistoryRecord | null>();
    /** Journals whose last line is torn (read in this session, not appended to yet). */
    protected readonly tornJournals = new Set<string>();
    protected labelsCache: LabelRecord[] | undefined;
    protected cleanupRunning: Promise<CleanupResult> | undefined;

    constructor(protected readonly options: LocalHistoryStoreOptions = {}) {
        this.dir = options.dir ?? defaultLocalHistoryDir();
        this.now = options.now ?? Date.now;
    }

    journalPath(file: string): string {
        const key = sha1(file);
        return path.join(this.dir, 'files', key.slice(0, 2), key + JOURNAL_SUFFIX);
    }

    blobPath(blob: string): string {
        return path.join(this.dir, 'blobs', blob.slice(0, 2), blob + BLOB_SUFFIX);
    }

    get labelsPath(): string {
        return path.join(this.dir, 'labels.jsonl');
    }

    /** Snapshots files as they are on disk; resolves to the number of revisions added. Never rejects. */
    async snapshot(files: readonly string[], options: SnapshotOptions = {}): Promise<number> {
        const unique = [...new Set(files)].filter(file => !isIgnoredPath(file, this.dir));
        const added = await mapLimit(unique, this.options.concurrency ?? LocalHistoryLimits.SNAPSHOT_CONCURRENCY, async file => {
            try {
                return await this.snapshotFile(file, options.kind ?? (options.label ? 'before-operation' : 'save'), options.label);
            } catch (error) {
                if (!isNotFound(error)) {
                    console.warn(`Forge Local History: could not snapshot ${file}`, error);
                }
                return false;
            }
        });
        return added.filter(Boolean).length;
    }

    /** The file's revisions with the labels of the projects containing it, newest first. */
    async history(file: string): Promise<LocalHistoryRevision[]> {
        const [records, labels] = await Promise.all([this.readRecords(file), this.readLabels()]);
        return buildHistory(file, records, labels);
    }

    /** The content of a revision (undefined: unknown revision, label without content or a lost blob). */
    async content(file: string, revisionId: string): Promise<RevisionContent | undefined> {
        const [records, labels] = await Promise.all([this.readRecords(file), this.readLabels()]);
        const record = resolveRevision(file, records, labels, revisionId);
        if (!record) {
            return undefined;
        }
        const packed = await readIfExists(this.blobPath(record.b));
        return packed ? { record, bytes: await gunzip(packed) } : undefined;
    }

    /** A project label; `files` are snapshotted under it too. */
    async putLabel(projectRoot: string, label: string, files: readonly string[] = []): Promise<void> {
        await this.mutex.run(LABELS_KEY, async () => {
            const labels = await this.readLabels();
            const record: LabelRecord = { t: nextRecordTime(this.now(), labels[labels.length - 1]?.t), l: label, r: projectRoot };
            await this.dirs.ensure(this.dir);
            await fs.appendFile(this.labelsPath, serializeRecord(record));
            this.labelsCache = [...labels, record];
        });
        await this.snapshot(files, { kind: 'label', label });
    }

    /** Writes a revision back to the file; the current content is snapshotted first («Before Revert»). */
    async revert(file: string, revisionId: string): Promise<boolean> {
        const content = await this.content(file, revisionId);
        if (!content) {
            return false;
        }
        await this.snapshot([file], { kind: 'before-operation', label: 'Before Revert' });
        await fs.writeFile(file, content.bytes);
        await this.snapshot([file]);
        return true;
    }

    /**
     * Retention: drops revisions older than the age limit, then the oldest ones while the blobs take more
     * than the size limit, and deletes unreferenced blobs. Runs in the background; one run at a time.
     */
    cleanup(): Promise<CleanupResult> {
        if (!this.cleanupRunning) {
            this.cleanupRunning = this.doCleanup().finally(() => {
                this.cleanupRunning = undefined;
            });
        }
        return this.cleanupRunning;
    }

    protected async snapshotFile(file: string, kind: LocalHistoryKind, label: string | undefined): Promise<boolean> {
        const limits = {
            maxFileBytes: this.options.maxFileBytes ?? LocalHistoryLimits.MAX_FILE_BYTES,
            maxBinaryBytes: this.options.maxBinaryBytes ?? LocalHistoryLimits.MAX_BINARY_BYTES
        };
        const stat = await fs.stat(file);
        if (!stat.isFile() || stat.size > limits.maxFileBytes) {
            return false;
        }
        const bytes = await fs.readFile(file);
        const binary = looksBinary(bytes);
        if (!withinSizeLimit(bytes.length, binary, limits)) {
            return false;
        }
        const blob = sha1(bytes);
        const journal = this.journalPath(file);
        return this.mutex.run(journal, async () => {
            const last = await this.lastRecord(file, journal);
            if (!shouldAppend(last, blob, kind, label)) {
                return false;
            }
            await this.writeBlob(blob, bytes);
            const record: HistoryRecord = {
                t: nextRecordTime(this.now(), last?.t),
                p: file,
                b: blob,
                s: bytes.length,
                k: kind,
                ...(label !== undefined ? { l: label } : {}),
                ...(binary ? { bin: 1 as const } : {})
            };
            await this.dirs.ensureParent(journal);
            const torn = this.tornJournals.delete(journal);
            await fs.appendFile(journal, (torn ? '\n' : '') + serializeRecord(record));
            this.lastRecords.set(journal, record);
            return true;
        });
    }

    protected async lastRecord(file: string, journal: string): Promise<HistoryRecord | undefined> {
        const cached = this.lastRecords.get(journal);
        if (cached !== undefined) {
            return cached && cached.p === file ? cached : undefined;
        }
        const text = (await readIfExists(journal))?.toString('utf8') ?? '';
        if (text && !text.endsWith('\n')) {
            // A torn append (crash): the next record must start on its own line.
            this.tornJournals.add(journal);
        }
        const records = parseRecords(text, file);
        const last = records[records.length - 1];
        this.lastRecords.set(journal, last ?? null);
        return last;
    }

    protected async writeBlob(blob: string, bytes: Buffer): Promise<void> {
        const target = this.blobPath(blob);
        try {
            // Already stored: refresh its time so a running cleanup does not take it as an orphan.
            const now = new Date(this.now());
            await fs.utimes(target, now, now);
            return;
        } catch (error) {
            if (!isNotFound(error)) {
                throw error;
            }
        }
        await this.dirs.ensureParent(target);
        await writeFileAtomic(target, await gzip(bytes));
    }

    protected async readRecords(file: string): Promise<HistoryRecord[]> {
        const text = await readIfExists(this.journalPath(file));
        return text ? parseRecords(text.toString('utf8'), file) : [];
    }

    protected async readLabels(): Promise<LabelRecord[]> {
        if (!this.labelsCache) {
            const text = await readIfExists(this.labelsPath);
            this.labelsCache = text ? parseLabels(text.toString('utf8')) : [];
        }
        return this.labelsCache;
    }

    protected async doCleanup(): Promise<CleanupResult> {
        const now = this.now();
        const scanned = await this.scanJournals();
        const labels = await this.readLabels();
        const blobs = await this.scanBlobs();
        const entries = [
            ...scanned.map(({ record }) => ({ time: record.t, blob: record.b })),
            ...labels.map(label => ({ time: label.t }))
        ];
        const retained = selectRetained(entries, {
            now,
            maxAgeMs: this.options.maxAgeMs ?? LocalHistoryLimits.MAX_AGE_MS,
            maxTotalBytes: this.options.maxTotalBytes ?? LocalHistoryLimits.MAX_TOTAL_BYTES,
            blobBytes: blob => blobs.get(blob)?.bytes ?? 0
        });

        // Dropped records per journal, by time (records appended since the scan are kept).
        const dropped = new Map<string, Set<number>>();
        scanned.forEach(({ journal, record }, index) => {
            if (!retained.kept.has(index)) {
                const times = dropped.get(journal) ?? new Set<number>();
                times.add(record.t);
                dropped.set(journal, times);
            }
        });
        let droppedRecords = 0;
        for (const [journal, times] of dropped) {
            droppedRecords += await this.mutex.run(journal, () => this.dropFromJournal(journal, times));
        }
        const droppedLabelTimes = new Set(labels.filter((_, index) => !retained.kept.has(scanned.length + index)).map(label => label.t));
        const droppedLabels = droppedLabelTimes.size === 0 ? 0 : await this.mutex.run(LABELS_KEY, async () => {
            this.labelsCache = undefined;
            const current = await this.readLabels();
            const rest = current.filter(label => !droppedLabelTimes.has(label.t));
            await writeFileAtomic(this.labelsPath, rest.map(serializeRecord).join(''));
            this.labelsCache = rest;
            return current.length - rest.length;
        });

        // Unreferenced blobs (and temp files left by a crash), unless written or reused very recently.
        const grace = this.options.orphanGraceMs ?? LocalHistoryLimits.ORPHAN_BLOB_GRACE_MS;
        let deletedBlobs = 0;
        for (const [blob, info] of blobs) {
            if (retained.liveBlobs.has(blob) || now - info.mtime < grace) {
                continue;
            }
            try {
                const stat = await fs.stat(info.file);
                if (now - stat.mtimeMs < grace) {
                    continue;
                }
                await fs.rm(info.file, { force: true });
                deletedBlobs++;
            } catch (error) {
                if (!isNotFound(error)) {
                    throw error;
                }
            }
        }
        return { droppedRecords, droppedLabels, deletedBlobs, totalBytes: retained.totalBytes };
    }

    /** Removes the records at `times` from a journal (deleting it when empty); returns how many went. */
    protected async dropFromJournal(journal: string, times: ReadonlySet<number>): Promise<number> {
        const text = await readIfExists(journal);
        if (!text) {
            this.lastRecords.delete(journal);
            return 0;
        }
        const records = parseRecords(text.toString('utf8'));
        const rest = records.filter(record => !times.has(record.t));
        if (rest.length === records.length) {
            return 0;
        }
        this.tornJournals.delete(journal);
        if (rest.length === 0) {
            await fs.rm(journal, { force: true });
            this.lastRecords.set(journal, null);
        } else {
            await writeFileAtomic(journal, rest.map(serializeRecord).join(''));
            this.lastRecords.set(journal, rest[rest.length - 1]);
        }
        return records.length - rest.length;
    }

    protected async scanJournals(): Promise<ScannedRecord[]> {
        const root = path.join(this.dir, 'files');
        const result: ScannedRecord[] = [];
        for (const bucket of await listDir(root)) {
            const bucketDir = path.join(root, bucket);
            for (const name of await listDir(bucketDir)) {
                const file = path.join(bucketDir, name);
                if (name.endsWith(TEMP_SUFFIX)) {
                    await this.removeStaleTemp(file);
                    continue;
                }
                if (!name.endsWith(JOURNAL_SUFFIX)) {
                    continue;
                }
                const text = await readIfExists(file);
                for (const record of text ? parseRecords(text.toString('utf8')) : []) {
                    result.push({ journal: file, record });
                }
            }
        }
        return result;
    }

    protected async scanBlobs(): Promise<Map<string, { readonly file: string; readonly bytes: number; readonly mtime: number }>> {
        const root = path.join(this.dir, 'blobs');
        const result = new Map<string, { readonly file: string; readonly bytes: number; readonly mtime: number }>();
        for (const bucket of await listDir(root)) {
            const bucketDir = path.join(root, bucket);
            const names = await listDir(bucketDir);
            await mapLimit(names, 16, async name => {
                const file = path.join(bucketDir, name);
                if (name.endsWith(TEMP_SUFFIX)) {
                    await this.removeStaleTemp(file);
                    return;
                }
                if (!name.endsWith(BLOB_SUFFIX)) {
                    return;
                }
                try {
                    const stat = await fs.stat(file);
                    result.set(name.slice(0, -BLOB_SUFFIX.length), { file, bytes: stat.size, mtime: stat.mtimeMs });
                } catch (error) {
                    if (!isNotFound(error)) {
                        throw error;
                    }
                }
            });
        }
        return result;
    }

    protected async removeStaleTemp(file: string): Promise<void> {
        try {
            const stat = await fs.stat(file);
            if (this.now() - stat.mtimeMs >= (this.options.orphanGraceMs ?? LocalHistoryLimits.ORPHAN_BLOB_GRACE_MS)) {
                await fs.rm(file, { force: true });
            }
        } catch (error) {
            if (!isNotFound(error)) {
                throw error;
            }
        }
    }
}
