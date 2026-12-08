import { createHash } from 'crypto';
import * as fs from 'fs';
import { LOG_PAGE_SIZE } from '../../../common/git-advanced-protocol.js';
import type { GitBlame, GitBlameRequest, GitFileHistoryPage, GitFileHistoryRequest } from '../../../common/git-advanced-protocol.js';
import { allUncommittedBlame, gitLineCount, parseBlamePorcelain } from '../../../common/blame/blame-parser.js';
import { FILE_HISTORY_FORMAT, decodeHistoryCursor, encodeHistoryCursor, parseFileHistory } from '../../../common/blame/file-history-parser.js';
import { resolveInRepo } from '../content.js';
import type { GitContent } from '../content.js';
import { errorText } from '../git-runner.js';
import type { GitRepositoryHandle } from '../repository.js';

/** Blames of editor text are cached this long (re-blame on focus / save of unchanged text is free). */
const BLAME_CACHE_TTL_MS = 30_000;
const BLAME_CACHE_ENTRIES = 8;
const MAX_HISTORY_PAGE = 5_000;

/** git refuses to blame a file it does not know in HEAD (untracked, or no commits yet). */
const UNKNOWN_FILE = /no such path|no such ref|bad revision|does not have any commits|not a valid object name|ambiguous argument 'HEAD'/i;

interface CachedBlame {
    readonly blame: GitBlame;
    readonly at: number;
}

/** Annotate (git blame) and File History (git log --follow) of one repository (stage 6, owner: Annotate). */
export class GitBlameOps {

    protected readonly cache = new Map<string, CachedBlame>();

    constructor(protected readonly handle: GitRepositoryHandle, protected readonly content: GitContent) { }

    async blame(request: GitBlameRequest): Promise<GitBlame> {
        const repo = this.handle.root;
        const text = request.ref ? undefined : request.text;
        const key = text !== undefined ? this.cacheKey(request.path, text) : undefined;
        if (key !== undefined) {
            const cached = this.cache.get(key);
            if (cached && Date.now() - cached.at < BLAME_CACHE_TTL_MS) {
                return { ...cached.blame, repo: request.repo };
            }
        }
        const args = ['blame', '--porcelain'];
        if (text !== undefined) {
            args.push('--contents', '-');
        }
        if (request.ref) {
            args.push(request.ref);
        }
        args.push('--', request.path);
        const result = await this.handle.read(args, { log: 'none', ...(text !== undefined ? { input: text } : {}) });
        let blame: GitBlame;
        if (result.code === 0) {
            blame = parseBlamePorcelain(result.stdout, request.repo, request.path);
        } else if (!request.ref && UNKNOWN_FILE.test(result.stderr)) {
            const lineCount = text !== undefined ? gitLineCount(text) : await this.workingLineCount(repo, request.path);
            blame = allUncommittedBlame(request.repo, request.path, lineCount);
        } else {
            throw new Error(`git blame failed: ${errorText(result)}`);
        }
        if (key !== undefined) {
            this.remember(key, blame);
        }
        return blame;
    }

    async getFileHistory(request: GitFileHistoryRequest): Promise<GitFileHistoryPage> {
        const skip = decodeHistoryCursor(request.cursor);
        const limit = Math.max(1, Math.min(request.limit ?? LOG_PAGE_SIZE, MAX_HISTORY_PAGE));
        // No --skip: with --follow it drops the renames of the skipped commits (see decodeHistoryCursor).
        const args = ['log', '--follow', '-z', '--name-status', '--no-color', `--format=${FILE_HISTORY_FORMAT}`,
            '-n', String(skip + limit + 1), 'HEAD', '--', request.path];
        const result = await this.handle.read(args, { log: 'none' });
        if (result.code !== 0) {
            // No commits yet: an empty history rather than an error.
            if (UNKNOWN_FILE.test(result.stderr)) {
                return { entries: [] };
            }
            throw new Error(`git log failed: ${errorText(result)}`);
        }
        const all = parseFileHistory(result.stdout, request.path);
        const entries = all.slice(skip, skip + limit);
        return all.length > skip + limit ? { entries, nextCursor: encodeHistoryCursor(skip + limit) } : { entries };
    }

    protected cacheKey(path: string, text: string): string {
        const head = this.handle.status?.branch.oid ?? '';
        const hash = createHash('sha1').update(text).digest('hex');
        return `${path}\0${head}\0${hash}`;
    }

    protected remember(key: string, blame: GitBlame): void {
        this.cache.delete(key);
        this.cache.set(key, { blame, at: Date.now() });
        while (this.cache.size > BLAME_CACHE_ENTRIES) {
            const oldest = this.cache.keys().next().value;
            if (oldest === undefined) {
                break;
            }
            this.cache.delete(oldest);
        }
    }

    protected async workingLineCount(root: string, relative: string): Promise<number> {
        try {
            return gitLineCount(await fs.promises.readFile(resolveInRepo(root, relative), 'utf8'));
        } catch {
            return 0;
        }
    }
}
