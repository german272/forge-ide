import * as fs from 'fs';
import * as path from 'path';
import { Worker } from 'worker_threads';
import type { GitCommitFile, GitFileDiff, GitLineChange, GitLineChangesRequest, GitLineChangesResult } from '../../common/git-protocol.js';
import { LARGE_DIFF_BYTES } from '../../common/git-protocol.js';
import { LINE_DIFF_FUNCTIONS, computeLineChanges, splitLines } from '../../common/line-diff.js';
import { ParsedFileDiff, ParsedHunk, addedLines, newFileHunks, parseUnifiedDiff, toGitFileDiff } from '../../common/hunks.js';
import type { GitRepositoryHandle } from './repository.js';

/** The empty tree: the base of everything in a repository without commits. */
export const EMPTY_TREE_OID = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/** Options that make `git diff` output independent of the user's diff config. */
export const DIFF_ARGS = ['diff', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', '--no-relative'];

/** Repository-relative path → absolute; refuses paths leaving the repository. */
export function resolveInRepo(root: string, relative: string): string {
    const absolute = path.resolve(root, ...relative.split('/'));
    if (absolute !== root && !absolute.startsWith(root + path.sep)) {
        throw new Error(`Path outside of the repository: ${relative}`);
    }
    return absolute;
}

/** NUL in the first 8000 bytes, like git's own heuristic. */
export function looksBinary(buffer: Buffer): boolean {
    const end = Math.min(buffer.length, 8000);
    for (let i = 0; i < end; i++) {
        if (buffer[i] === 0) {
            return true;
        }
    }
    return false;
}

async function readWorkingFile(root: string, relative: string): Promise<Buffer | undefined> {
    try {
        return await fs.promises.readFile(resolveInRepo(root, relative));
    } catch {
        return undefined;
    }
}

let workerSource: string | undefined;

/** Worker source: the self-contained line-diff functions, the first one called as an expression. */
function lineDiffWorkerSource(): string {
    if (!workerSource) {
        const [entry, ...helpers] = LINE_DIFF_FUNCTIONS;
        workerSource = [
            "'use strict';",
            "const { parentPort, workerData } = require('worker_threads');",
            // esbuild's keepNames wraps functions in __name(); the worker has no such helper.
            'var __name = (target) => target;',
            ...helpers.map(fn => String(fn)),
            `const __entry = (${String(entry)});`,
            'parentPort.postMessage(__entry(workerData.base, workerData.current));'
        ].join('\n');
    }
    return workerSource;
}

/** computeLineChanges in a worker thread (large files must not block the backend's event loop). */
export function computeLineChangesInWorker(base: string, current: string): Promise<GitLineChange[]> {
    return new Promise((resolve, reject) => {
        const worker = new Worker(lineDiffWorkerSource(), { eval: true, workerData: { base, current } });
        worker.once('message', (changes: GitLineChange[]) => {
            resolve(changes);
            worker.terminate().catch(() => undefined);
        });
        worker.once('error', reject);
        worker.once('exit', code => {
            if (code !== 0) {
                reject(new Error(`line diff worker exited with ${code}`));
            }
        });
    });
}

const BLOB_CACHE_ENTRIES = 32;
const BLOB_CACHE_BYTES = 64 * 1024 * 1024;

/** File contents, diffs and the change gutter of one repository. */
export class GitContent {

    /** HEAD blobs by oid (content-addressed, never stale): the gutter re-diffs on every edit. */
    protected readonly blobs = new Map<string, string>();
    protected blobBytes = 0;
    protected hasHeadCache: { oid: string | undefined; at: number } | undefined;

    constructor(protected readonly handle: GitRepositoryHandle) { }

    protected get root(): string {
        return this.handle.root;
    }

    /** Commit id of HEAD, undefined in an empty repository. */
    async headOid(): Promise<string | undefined> {
        const result = await this.handle.read(['rev-parse', '--verify', '-q', 'HEAD'], { log: 'none' });
        return result.code === 0 ? result.stdout.trim() : undefined;
    }

    /** 'HEAD' in a repository without commits → the empty tree. */
    async resolveBase(base: string): Promise<string> {
        if (base === 'HEAD' && await this.headOid() === undefined) {
            return EMPTY_TREE_OID;
        }
        return base;
    }

    protected revisionSpec(ref: string, relative: string): string {
        return ref === ':' ? `:${relative}` : `${ref}:${relative}`;
    }

    async showFile(relative: string, ref: string): Promise<string | undefined> {
        resolveInRepo(this.root, relative);
        const result = await this.handle.read(['cat-file', 'blob', this.revisionSpec(ref, relative)], { log: 'none' });
        return result.code === 0 ? result.stdout : undefined;
    }

    /** Blob id of a file at a revision; undefined when the file is not there. */
    async blobOid(relative: string, ref: string): Promise<string | undefined> {
        const result = await this.handle.read(['rev-parse', '--verify', '-q', this.revisionSpec(ref, relative)], { log: 'none' });
        return result.code === 0 ? result.stdout.trim() : undefined;
    }

    protected async blobText(oid: string): Promise<string | undefined> {
        const cached = this.blobs.get(oid);
        if (cached !== undefined) {
            // Refresh LRU position.
            this.blobs.delete(oid);
            this.blobs.set(oid, cached);
            return cached;
        }
        const result = await this.handle.read(['cat-file', 'blob', oid], { log: 'none' });
        if (result.code !== 0) {
            return undefined;
        }
        const text = result.stdout;
        this.blobs.set(oid, text);
        this.blobBytes += text.length;
        while (this.blobs.size > BLOB_CACHE_ENTRIES || (this.blobBytes > BLOB_CACHE_BYTES && this.blobs.size > 1)) {
            const [oldest, value] = this.blobs.entries().next().value as [string, string];
            this.blobs.delete(oldest);
            this.blobBytes -= value.length;
        }
        return text;
    }

    /**
     * Parsed `git diff -U0 <base> -- path` of the working tree file. A file missing from the base (untracked
     * or new) is one hunk adding every line.
     */
    async parsedFileDiff(relative: string, base: string = 'HEAD'): Promise<ParsedFileDiff> {
        resolveInRepo(this.root, relative);
        const resolved = base === ':' ? ':' : await this.resolveBase(base);
        const inBase = resolved === ':' ? await this.blobOid(relative, ':') : await this.blobOid(relative, resolved);
        if (inBase === undefined) {
            const buffer = await readWorkingFile(this.root, relative);
            const binary = buffer !== undefined && looksBinary(buffer);
            return {
                oldPath: undefined, newPath: relative, binary, newFile: true, deletedFile: false,
                hunks: buffer && !binary ? newFileHunks(buffer.toString('utf8')) : []
            };
        }
        const args = resolved === ':' ? [...DIFF_ARGS, '--', relative] : [...DIFF_ARGS, resolved, '--', relative];
        const result = await this.handle.read(['--literal-pathspecs', ...args], { log: 'none' });
        const files = result.code === 0 ? parseUnifiedDiff(result.stdout) : [];
        return files.find(f => f.newPath === relative || f.oldPath === relative)
            ?? { oldPath: relative, newPath: relative, binary: false, newFile: false, deletedFile: false, hunks: [] };
    }

    async getFileDiff(relative: string, base: string = 'HEAD'): Promise<GitFileDiff> {
        return toGitFileDiff(this.root, relative, await this.parsedFileDiff(relative, base));
    }

    async getLineChanges(request: GitLineChangesRequest): Promise<GitLineChangesResult> {
        const ref = request.ref ?? 'HEAD';
        let current = request.text;
        if (current === undefined) {
            const buffer = await readWorkingFile(this.root, request.path);
            if (buffer && looksBinary(buffer)) {
                return { tracked: true, changes: [] };
            }
            current = buffer ? buffer.toString('utf8') : '';
        }
        const oid = await this.blobOid(request.path, ref);
        if (oid === undefined) {
            const lines = splitLines(current);
            return {
                tracked: false,
                changes: lines.length > 0 ? [{ kind: 'added', startLine: 1, lineCount: lines.length, baseText: [], baseStart: 1 }] : []
            };
        }
        const base = await this.blobText(oid);
        if (base === undefined || base.includes('\0')) {
            return { tracked: true, changes: [] };
        }
        if (base === current) {
            return { tracked: true, changes: [] };
        }
        const changes = base.length + current.length > LARGE_DIFF_BYTES
            ? await computeLineChangesInWorker(base, current)
            : computeLineChanges(base, current);
        return { tracked: true, changes };
    }

    /** Added lines containing TODO / FIXME in the parts of the files that would be committed. */
    async findTodos(files: readonly GitCommitFile[]): Promise<{ path: string; line: number; text: string }[]> {
        const result: { path: string; line: number; text: string }[] = [];
        for (const file of files) {
            const diff = await this.parsedFileDiff(file.path);
            if (diff.binary) {
                continue;
            }
            const selected = file.hunks ? new Set(file.hunks) : undefined;
            const hunks: ParsedHunk[] = diff.hunks.filter(h => !selected || selected.has(h.id));
            for (const added of addedLines(hunks)) {
                if (/\b(TODO|FIXME)\b/.test(added.text)) {
                    result.push({ path: file.path, line: added.line, text: added.text.trim() });
                }
            }
        }
        return result;
    }
}
