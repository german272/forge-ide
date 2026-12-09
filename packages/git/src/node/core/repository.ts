import * as fs from 'fs';
import * as path from 'path';
import type { GitOperation, GitRepository, GitStatus } from '../../common/git-protocol.js';
import { MAX_STATUS_ENTRIES } from '../../common/git-protocol.js';
import { ParsedStatus, excludeFolders, isPathInside, parseStatusV2, stripSlash } from '../../common/status-parser.js';
import { expandRenamePaths, mergeStatus, statusKey } from '../../common/status-merge.js';
import { GitCommandQueue, WriteOptions } from './command-queue.js';
import type { GitConsoleLog } from './console-log.js';
import { GitLogMode, GitRunResult, runGit } from './git-runner.js';

/** Watcher debounce (spec: «пересчёт по событиям вотчера с debounce 300 мс»). */
export const WATCH_DEBOUNCE_MS = 300;
/** More changed paths than this in one debounce window → a full status instead of an incremental one. */
export const MAX_INCREMENTAL_PATHS = 100;
export const READ_TIMEOUT_MS = 120_000;

export const STATUS_ARGS = ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all', '--ignored=matching'];

export interface RepositoryHost {
    readonly console: GitConsoleLog;
    publishStatus(status: GitStatus): void;
    refsChanged(repo: string): void;
}

export interface RunOptions {
    readonly log?: GitLogMode;
    readonly env?: Readonly<Record<string, string>>;
    readonly input?: string | Buffer;
    readonly timeoutMs?: number;
    readonly onConsoleEntry?: (entryId: number) => void;
    /** Cancels the command (see GitRunOptions.signal). */
    readonly signal?: AbortSignal;
}

export interface RepositoryWriteOptions extends Partial<WriteOptions> {
    /** Fire onDidChangeRefs afterwards (checkout, branch ops, fetch, …). */
    readonly refs?: boolean;
    /** Recompute the full status afterwards and wait for it (default: when the write blocks status). */
    readonly refreshStatus?: boolean;
}

/** What a `.git` path means for us; everything else in the git dir (objects, logs, locks) is noise. */
export function classifyGitDirPath(sub: string): { status: boolean; refs: boolean } {
    const name = sub.replace(/\\/g, '/');
    if (name.endsWith('.lock')) {
        return { status: false, refs: false };
    }
    if (name === 'HEAD' || name === 'packed-refs' || name === 'refs' || name.startsWith('refs/')) {
        return { status: true, refs: true };
    }
    if (name === 'index' || name === 'MERGE_HEAD' || name === 'CHERRY_PICK_HEAD' || name === 'REVERT_HEAD'
        || name.startsWith('REBASE_') || name === 'rebase-merge' || name.startsWith('rebase-merge/')
        || name === 'rebase-apply' || name.startsWith('rebase-apply/')) {
        return { status: true, refs: false };
    }
    return { status: false, refs: false };
}

export async function detectOperation(gitDir: string): Promise<GitOperation | undefined> {
    const exists = async (name: string): Promise<boolean> => {
        try {
            await fs.promises.access(path.join(gitDir, name));
            return true;
        } catch {
            return false;
        }
    };
    const [rebaseMerge, rebaseApply, merge, cherryPick, revert, bisect] = await Promise.all(
        ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG'].map(exists));
    if (rebaseMerge || rebaseApply) {
        return 'rebase';
    }
    if (merge) {
        return 'merge';
    }
    if (cherryPick) {
        return 'cherry-pick';
    }
    if (revert) {
        return 'revert';
    }
    return bisect ? 'bisect' : undefined;
}

interface PendingStatus {
    full: boolean;
    readonly paths: Set<string>;
    readonly waiters: (() => void)[];
}

/**
 * One open repository: command queue, status (full and incremental, deduplicated), file watcher.
 */
export class GitRepositoryHandle {

    readonly queue = new GitCommandQueue();
    /** Repository-relative folders of repositories nested inside this one: excluded from its status. */
    nestedFolders: readonly string[] = [];

    protected parsed: ParsedStatus | undefined;
    protected published: GitStatus | undefined;
    protected lastKey: string | undefined;
    protected generation = 0;
    protected pending: PendingStatus = { full: false, paths: new Set(), waiters: [] };
    protected statusRunning = false;
    protected disposed = false;
    protected readonly watchers: fs.FSWatcher[] = [];
    protected debounceTimer: ReturnType<typeof setTimeout> | undefined;
    protected watchFull = false;
    protected watchRefs = false;
    protected readonly watchPaths = new Set<string>();
    protected ignoredFiles = new Set<string>();
    protected ignoredFolders: string[] = [];
    protected readonly unsubscribe: () => void;

    constructor(readonly repo: GitRepository, protected readonly host: RepositoryHost, protected readonly debounceMs: number = WATCH_DEBOUNCE_MS) {
        this.unsubscribe = this.queue.onBlockingWritesDone.on(() => this.kick());
    }

    get root(): string {
        return this.repo.root;
    }

    get status(): GitStatus | undefined {
        return this.published;
    }

    get lastParsed(): ParsedStatus | undefined {
        return this.parsed;
    }

    /** Runs git now (inside a queued task, or for commands that must not queue). */
    run(args: readonly string[], options: RunOptions & { readonly readOnly?: boolean } = {}): Promise<GitRunResult> {
        return runGit({
            cwd: this.root,
            args,
            env: options.env,
            input: options.input,
            readOnly: options.readOnly,
            timeoutMs: options.timeoutMs,
            onConsoleEntry: options.onConsoleEntry,
            signal: options.signal,
            log: { console: this.host.console, repo: this.root, mode: options.log ?? 'full' }
        });
    }

    /** An info line in a Console entry (askpass prompts and answers). */
    consoleInfo(entryId: number, text: string): void {
        this.host.console.info(entryId, text);
    }

    /** A queued read-only command (parallel with other reads). Logged as a background line by default. */
    read(args: readonly string[], options: RunOptions = {}): Promise<GitRunResult> {
        return this.queue.read(() => this.run(args, { ...options, readOnly: true, log: options.log ?? 'background', timeoutMs: options.timeoutMs ?? READ_TIMEOUT_MS }));
    }

    /** A queued write: `task` runs alone among writes; status follows it. */
    async write<T>(task: () => Promise<T>, options: RepositoryWriteOptions = {}): Promise<T> {
        const blocksStatus = options.blocksStatus ?? true;
        try {
            return await this.queue.write(task, { blocksStatus });
        } finally {
            if (options.refs) {
                this.host.refsChanged(this.root);
            }
            if (options.refreshStatus ?? blocksStatus) {
                await this.requestStatus();
            }
        }
    }

    /**
     * Recompute status: `paths` = incremental (merged into the last full status), none = full. Resolves
     * once a status covering the request was computed (published, or identical to the last one).
     */
    requestStatus(paths?: readonly string[]): Promise<void> {
        if (this.disposed) {
            return Promise.resolve();
        }
        return new Promise<void>(resolve => {
            if (paths === undefined || paths.length === 0) {
                this.pending.full = true;
            } else {
                for (const p of paths) {
                    this.pending.paths.add(stripSlash(p));
                }
            }
            this.pending.waiters.push(resolve);
            this.kick();
        });
    }

    protected kick(): void {
        if (this.statusRunning || this.disposed || this.pending.waiters.length === 0 || this.queue.statusBlocked) {
            if (this.disposed) {
                this.flushWaiters();
            }
            return;
        }
        const batch = this.pending;
        this.pending = { full: false, paths: new Set(), waiters: [] };
        this.statusRunning = true;
        const incremental = !batch.full && this.parsed !== undefined && batch.paths.size > 0 && batch.paths.size <= MAX_INCREMENTAL_PATHS;
        this.computeStatus(incremental ? [...batch.paths] : undefined)
            .catch(error => console.error(`Forge git: status of ${this.root} failed`, error))
            .finally(() => {
                this.statusRunning = false;
                for (const waiter of batch.waiters) {
                    waiter();
                }
                this.kick();
            });
    }

    protected flushWaiters(): void {
        const waiters = this.pending.waiters.splice(0);
        for (const waiter of waiters) {
            waiter();
        }
    }

    protected async computeStatus(paths: string[] | undefined): Promise<void> {
        const args = paths
            ? ['--literal-pathspecs', ...STATUS_ARGS, '--', ...expandRenamePaths(this.parsed, paths)]
            : STATUS_ARGS;
        const result = await this.run(args, { readOnly: true, log: 'background', timeoutMs: READ_TIMEOUT_MS });
        if (result.code !== 0 || this.disposed) {
            if (result.code !== 0) {
                console.warn(`Forge git: git status failed in ${this.root}: ${result.stderr.trim()}`);
            }
            return;
        }
        let parsed = excludeFolders(parseStatusV2(result.stdout, MAX_STATUS_ENTRIES), this.nestedFolders);
        if (paths && this.parsed) {
            parsed = mergeStatus(this.parsed, parsed, paths);
        }
        const operation = await detectOperation(this.repo.gitDir);
        this.parsed = parsed;
        this.updateIgnoredIndex(parsed);
        const key = statusKey(parsed, operation);
        if (key === this.lastKey) {
            return;
        }
        this.lastKey = key;
        const status: GitStatus = {
            repo: this.root,
            branch: parsed.branch,
            changes: parsed.changes,
            ignored: parsed.ignored,
            truncated: parsed.truncated,
            ...(operation ? { operation } : {}),
            generation: ++this.generation,
            computedAt: Date.now()
        };
        this.published = status;
        this.host.publishStatus(status);
    }

    protected updateIgnoredIndex(parsed: ParsedStatus): void {
        const files = new Set<string>();
        const folders: string[] = [];
        for (const entry of parsed.ignored) {
            if (entry.endsWith('/')) {
                folders.push(entry.substring(0, entry.length - 1));
            } else {
                files.add(entry);
            }
        }
        this.ignoredFiles = files;
        this.ignoredFolders = folders;
    }

    /** The path is ignored per the last status, or belongs to a nested repository. */
    isIgnoredPath(relative: string): boolean {
        if (this.ignoredFiles.has(relative)) {
            return true;
        }
        for (const folder of this.ignoredFolders) {
            if (isPathInside(relative, folder)) {
                return true;
            }
        }
        return this.nestedFolders.some(folder => isPathInside(relative, folder));
    }

    // -----------------------------------------------------------------------------------------------------
    // Watcher

    startWatching(): void {
        if (this.disposed || this.watchers.length > 0) {
            return;
        }
        const ownGitDir = path.join(this.root, '.git');
        const gitDirInside = this.repo.gitDir === ownGitDir;
        this.watch(this.root, filename => this.onWorkingTreeEvent(filename, gitDirInside));
        if (!gitDirInside) {
            this.watch(this.repo.gitDir, filename => this.onGitDirEvent(filename));
        }
    }

    protected watch(folder: string, listener: (filename: string | undefined) => void): void {
        try {
            const watcher = fs.watch(folder, { recursive: true }, (_event, filename) => listener(filename ?? undefined));
            watcher.on('error', error => console.warn(`Forge git: watcher error in ${folder}`, error));
            this.watchers.push(watcher);
        } catch (error) {
            console.warn(`Forge git: cannot watch ${folder}`, error);
        }
    }

    protected onWorkingTreeEvent(filename: string | undefined, gitDirInside: boolean): void {
        if (filename === undefined) {
            this.queueWatchEvent({ full: true });
            return;
        }
        const relative = filename.split(path.sep).join('/');
        if (relative === '.git' || relative.startsWith('.git/')) {
            if (gitDirInside && relative.startsWith('.git/')) {
                this.onGitDirEvent(relative.substring(5));
            }
            return;
        }
        if (this.isIgnoredPath(relative)) {
            return;
        }
        this.queueWatchEvent({ path: relative });
    }

    protected onGitDirEvent(filename: string | undefined): void {
        if (filename === undefined) {
            this.queueWatchEvent({ full: true, refs: true });
            return;
        }
        const kind = classifyGitDirPath(filename.split(path.sep).join('/'));
        if (kind.status || kind.refs) {
            this.queueWatchEvent({ full: kind.status, refs: kind.refs });
        }
    }

    protected queueWatchEvent(event: { full?: boolean; refs?: boolean; path?: string }): void {
        if (this.disposed) {
            return;
        }
        if (event.full) {
            this.watchFull = true;
        }
        if (event.refs) {
            this.watchRefs = true;
        }
        if (event.path !== undefined) {
            this.watchPaths.add(event.path);
        }
        clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => this.flushWatchEvents(), this.debounceMs);
    }

    protected flushWatchEvents(): void {
        this.debounceTimer = undefined;
        const full = this.watchFull || this.watchPaths.size > MAX_INCREMENTAL_PATHS;
        const refs = this.watchRefs;
        const paths = [...this.watchPaths];
        this.watchFull = false;
        this.watchRefs = false;
        this.watchPaths.clear();
        if (refs) {
            this.host.refsChanged(this.root);
        }
        if (full) {
            this.requestStatus().catch(() => undefined);
        } else if (paths.length > 0) {
            this.requestStatus(paths).catch(() => undefined);
        }
    }

    dispose(): void {
        this.disposed = true;
        clearTimeout(this.debounceTimer);
        for (const watcher of this.watchers) {
            watcher.close();
        }
        this.watchers.length = 0;
        this.unsubscribe();
        this.queue.dispose();
        this.flushWaiters();
    }
}
