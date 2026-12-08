import * as fs from 'fs';
import * as path from 'path';
import type { GitChange, GitOperationResult } from '../../../common/git-protocol.js';
import type {
    GitAuthor, GitCommitDetails, GitContainingRefs, GitLogFilter, GitLogPage, GitLogRequest
} from '../../../common/git-advanced-protocol.js';
import { LOG_PAGE_SIZE } from '../../../common/git-advanced-protocol.js';
import { EMPTY_GRAPH_STATE, GraphState, flatGraph, layoutGraph } from '../../../common/log/graph-layout.js';
import { filterKey, hasGraph, hashLogArgs, logArgs, normalizeFilter } from '../../../common/log/log-args.js';
import {
    DECORATION_FORMAT, DETAILS_FORMAT, Decorations, GRAPH_FORMAT, HeadFile, LOG_FORMAT, parseCommitDetails, parseContainingBranches,
    parseDecorations, parseGraphRecords, parseHeadFile, parseLines, parseLogRecords, parseShortlog, toLogCommit
} from '../../../common/log/log-parser.js';
import { parseNameStatus } from '../../../common/refs-parser.js';
import type { GitContent } from '../content.js';
import { GitRunResult, combinedOutput, errorText } from '../git-runner.js';
import type { GitRepositoryHandle } from '../repository.js';

/** Cursors kept per repository (each holds the lane state and the refs of one Log view). */
export const LOG_CURSOR_CACHE_SIZE = 8;
export const MAX_CONTAINING_REFS = 100;
export const MAX_AUTHORS = 500;
/** Upper bound of one page (a client asking for more gets this many). */
const MAX_PAGE_SIZE = 5_000;

/** What a cursor stands for: the next page starts after `skip` commits of the view with filter `key`. */
interface CursorState {
    readonly id: number;
    readonly key: string;
    readonly skip: number;
    readonly graph: GraphState;
    readonly maxColumns: number;
    readonly decorations: Decorations;
}

interface CursorToken {
    readonly id: number;
    readonly key: string;
    readonly skip: number;
}

function encodeCursor(token: CursorToken): string {
    return Buffer.from(JSON.stringify(token), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): CursorToken | undefined {
    try {
        const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
        if (typeof parsed !== 'object' || parsed === null) {
            return undefined;
        }
        const { id, key, skip } = parsed as Record<string, unknown>;
        return typeof id === 'number' && typeof key === 'string' && typeof skip === 'number' && skip >= 0 ? { id, key, skip } : undefined;
    } catch {
        return undefined;
    }
}

function result(run: GitRunResult): GitOperationResult {
    const output = combinedOutput(run);
    return run.code === 0 ? { ok: true, output } : { ok: false, output, error: errorText(run) };
}

/** Log, graph layout, commit details, containing refs, authors, tags of one repository (stage 6, owner: Log). */
export class GitLogOps {

    /** LRU of cursor states (Map keeps insertion order; a hit is re-inserted). */
    protected readonly cursors = new Map<number, CursorState>();
    protected nextCursorId = 1;

    constructor(protected readonly handle: GitRepositoryHandle, protected readonly content: GitContent) { }

    // -----------------------------------------------------------------------------------------------------
    // Log

    /**
     * One page: one `git log` for the commits and one `for-each-ref` for the decorations (first page; next
     * pages reuse the refs of their cursor), in parallel. No per-commit processes.
     */
    async getLog(request: GitLogRequest): Promise<GitLogPage> {
        const filter = normalizeFilter(request.filter);
        const limit = Math.max(1, Math.min(MAX_PAGE_SIZE, Math.floor(request.limit ?? LOG_PAGE_SIZE)));
        if (filter.hash !== undefined) {
            return this.getByHash(filter.hash);
        }
        const key = filterKey(filter);
        const token = request.cursor ? decodeCursor(request.cursor) : undefined;
        const skip = token && token.key === key ? token.skip : 0;
        const cached = token && token.key === key ? this.takeCursor(token.id) : undefined;
        const graphed = hasGraph(filter);

        const [log, decorations, start] = await Promise.all([
            this.handle.read(logArgs(filter, { format: LOG_FORMAT, skip, count: limit + 1 }), { log: 'none' }),
            cached ? Promise.resolve(cached.decorations) : this.readDecorations(),
            cached || skip === 0 || !graphed
                ? Promise.resolve({ graph: cached?.graph ?? EMPTY_GRAPH_STATE, maxColumns: cached?.maxColumns ?? 0 })
                : this.recomputeGraphState(filter, skip)
        ]);
        if (log.code !== 0) {
            // Unknown ref, empty repository (no HEAD yet), bad path: an empty Log.
            return { commits: [], graph: [], maxColumns: 0 };
        }
        const parsed = parseLogRecords(log.stdout);
        const more = parsed.length > limit;
        const page = more ? parsed.slice(0, limit) : parsed;
        const layout = graphed ? layoutGraph(page, start.graph) : flatGraph(page.length);
        const maxColumns = Math.max(start.maxColumns, layout.maxColumns);
        let nextCursor: string | undefined;
        if (more) {
            const id = this.nextCursorId++;
            this.putCursor({ id, key, skip: skip + page.length, graph: layout.state, maxColumns, decorations });
            nextCursor = encodeCursor({ id, key, skip: skip + page.length });
        }
        return {
            commits: page.map(commit => toLogCommit(commit, decorations)),
            graph: layout.rows,
            maxColumns,
            ...(nextCursor ? { nextCursor } : {})
        };
    }

    protected async getByHash(hash: string): Promise<GitLogPage> {
        const args = hashLogArgs(hash, LOG_FORMAT);
        if (!args) {
            return { commits: [], graph: [], maxColumns: 0 };
        }
        const [log, decorations] = await Promise.all([this.handle.read(args, { log: 'none' }), this.readDecorations()]);
        const commits = log.code === 0 ? parseLogRecords(log.stdout).slice(0, 1) : [];
        return { commits: commits.map(commit => toLogCommit(commit, decorations)), graph: flatGraph(commits.length).rows, maxColumns: commits.length };
    }

    /** The cursor expired (LRU): lay out the first `skip` commits again to get the lane state. */
    protected async recomputeGraphState(filter: GitLogFilter, skip: number): Promise<{ graph: GraphState; maxColumns: number }> {
        const run = await this.handle.read(logArgs(filter, { format: GRAPH_FORMAT, count: skip }), { log: 'none' });
        if (run.code !== 0) {
            return { graph: EMPTY_GRAPH_STATE, maxColumns: 0 };
        }
        const layout = layoutGraph(parseGraphRecords(run.stdout));
        return { graph: layout.state, maxColumns: layout.maxColumns };
    }

    protected takeCursor(id: number): CursorState | undefined {
        const state = this.cursors.get(id);
        if (state) {
            // A cursor may be asked for again (a retried page): keep it, as the most recently used.
            this.cursors.delete(id);
            this.cursors.set(id, state);
        }
        return state;
    }

    protected putCursor(state: CursorState): void {
        this.cursors.set(state.id, state);
        while (this.cursors.size > LOG_CURSOR_CACHE_SIZE) {
            const oldest = this.cursors.keys().next().value;
            if (oldest === undefined) {
                break;
            }
            this.cursors.delete(oldest);
        }
    }

    protected async readDecorations(): Promise<Decorations> {
        const [refs, head] = await Promise.all([
            this.handle.read(['for-each-ref', `--format=${DECORATION_FORMAT}`, 'refs/heads', 'refs/remotes', 'refs/tags'], { log: 'none' }),
            this.readHead()
        ]);
        return parseDecorations(refs.code === 0 ? refs.stdout : '', head);
    }

    /** `.git/HEAD` read directly (no process): the current branch or the detached commit. */
    protected async readHead(): Promise<HeadFile> {
        try {
            return parseHeadFile(await fs.promises.readFile(path.join(this.handle.repo.gitDir, 'HEAD'), 'utf8'));
        } catch {
            return {};
        }
    }

    // -----------------------------------------------------------------------------------------------------
    // Details

    async getCommitDetails(oid: string): Promise<GitCommitDetails> {
        const revision = this.checkRevision(oid);
        const run = await this.handle.read(
            ['show', '-z', '--name-status', '-M', '--diff-merges=first-parent', '--no-color', '--no-ext-diff', `--format=${DETAILS_FORMAT}`, revision, '--'],
            { log: 'none' });
        const details = run.code === 0 ? parseCommitDetails(run.stdout) : undefined;
        if (!details) {
            throw new Error(run.code === 0 ? `Cannot read commit ${oid}` : errorText(run));
        }
        return details;
    }

    async getContainingRefs(oid: string): Promise<GitContainingRefs> {
        const revision = this.checkRevision(oid);
        const [branches, tags] = await Promise.all([
            this.handle.read(['branch', '-a', '--format=%(refname)%00%(symref)', '--contains', revision], { log: 'none' }),
            this.handle.read(['tag', '--sort=-creatordate', '--contains', revision], { log: 'none' })
        ]);
        const branchNames = branches.code === 0 ? parseContainingBranches(branches.stdout) : [];
        const tagNames = tags.code === 0 ? parseLines(tags.stdout) : [];
        return {
            branches: branchNames.slice(0, MAX_CONTAINING_REFS),
            tags: tagNames.slice(0, MAX_CONTAINING_REFS),
            truncated: branchNames.length > MAX_CONTAINING_REFS || tagNames.length > MAX_CONTAINING_REFS
        };
    }

    async getAuthors(): Promise<GitAuthor[]> {
        // Revisions are given explicitly: without them shortlog reads a log from stdin.
        const run = await this.handle.read(['shortlog', '-sne', '--branches', '--remotes', '--tags', 'HEAD', '--'], { log: 'none' });
        return run.code === 0 ? parseShortlog(run.stdout, MAX_AUTHORS) : [];
    }

    /** Two-dot changes between `from` and `to`, or between `from` and the working tree ('working'). */
    async getChanges(from: string, to: string): Promise<GitChange[]> {
        const args = ['diff', '--name-status', '-z', '-M', '--no-color', '--no-ext-diff', this.checkRevision(from)];
        if (to !== 'working') {
            args.push(this.checkRevision(to));
        }
        args.push('--');
        const run = await this.handle.read(args, { log: 'none' });
        if (run.code !== 0) {
            throw new Error(errorText(run));
        }
        return parseNameStatus(run.stdout);
    }

    /** Lightweight tag, or annotated with a message. */
    async createTag(name: string, ref: string, message?: string): Promise<GitOperationResult> {
        const tag = name.trim();
        if (!tag || tag.startsWith('-')) {
            return { ok: false, output: '', error: `'${name}' is not a valid tag name` };
        }
        const revision = this.checkRevision(ref || 'HEAD');
        const args = message?.trim() ? ['tag', '-a', '-m', message.trim(), tag, revision] : ['tag', tag, revision];
        return this.handle.write(async () => result(await this.handle.run(args)), { refs: true, blocksStatus: false });
    }

    /** A revision from the client must not look like an option. */
    protected checkRevision(revision: string): string {
        const value = revision.trim();
        if (!value || value.startsWith('-')) {
            throw new Error(`Invalid revision: '${revision}'`);
        }
        return value;
    }
}
