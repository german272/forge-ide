import { execFile } from 'child_process';
import * as fs from 'fs';
import { inject, injectable } from '@theia/core/shared/inversify';
import { FileUri } from '@theia/core/lib/common/file-uri';
import {
    LinePreview, SearchInWorkspaceClient, SearchInWorkspaceOptions, SearchInWorkspaceResult, SearchInWorkspaceServer
} from '@theia/search-in-workspace/lib/common/search-in-workspace-interface';
import { FileMatches, ForgeSearchClient, ForgeSearchServer, LineMatch, SearchRequest } from '../common/search-protocol.js';
import { linePreview } from '../common/text-search.js';

/** The first batch goes out right away (first results budget), later ones at most this often. */
const BATCH_INTERVAL_MS = 30;
/** A batch is sent early once it holds this many files. */
const BATCH_MAX_FILES = 200;

interface RunningSearch {
    readonly id: number;
    readonly channel: string;
    readonly request: SearchRequest;
    rgId?: number;
    pending: FileMatches[];
    timer?: ReturnType<typeof setTimeout>;
    lastFlush: number;
    matches: number;
    done: boolean;
}

function toLineMatch(match: SearchInWorkspaceResult['matches'][number]): LineMatch {
    const column = match.character - 1;
    if (typeof match.lineText === 'string') {
        return { line: match.line, column, length: match.length, ...linePreview(match.lineText, column, match.length) };
    }
    const preview: LinePreview = match.lineText;
    return { line: match.line, column, length: match.length, preview: preview.text, previewColumn: preview.character - 1 };
}

/**
 * Search backend for the Find popup and the Find window, one instance per frontend connection.
 *
 * Runs ripgrep through the stock `RipgrepSearchInWorkspaceServer` of @theia/search-in-workspace
 * (same binary, arguments and JSON parsing), and adds what the popup needs on top:
 * - results go to the frontend in batches (one RPC message per ~30 ms instead of one per file);
 * - a new search cancels the previous search of the same channel, which kills its rg process;
 * - search ids come from the client, so a batch can never arrive before its id is known;
 * - explicit file lists (Open Files, Changed Files…) and the list of git-changed files.
 */
@injectable()
export class ForgeSearchServerImpl implements ForgeSearchServer, SearchInWorkspaceClient {

    @inject(SearchInWorkspaceServer) protected readonly ripgrep!: SearchInWorkspaceServer;

    protected client: ForgeSearchClient | undefined;
    protected readonly searches = new Map<number, RunningSearch>();
    protected readonly byRgId = new Map<number, RunningSearch>();
    protected readonly byChannel = new Map<string, RunningSearch>();
    protected clientAttached = false;

    setClient(client: ForgeSearchClient | undefined): void {
        this.client = client;
    }

    async search(searchId: number, request: SearchRequest): Promise<void> {
        this.attachToRipgrep();
        const previous = this.byChannel.get(request.channel);
        if (previous) {
            await this.cancel(previous.id);
        }
        const search: RunningSearch = { id: searchId, channel: request.channel, request, pending: [], lastFlush: 0, matches: 0, done: false };
        this.searches.set(searchId, search);
        this.byChannel.set(request.channel, search);

        let include = [...request.include];
        if (request.searchPaths) {
            // Absolute include paths that exist become rg's search paths (RipgrepSearchInWorkspaceServer),
            // the remaining include globs (file mask) still filter folders.
            const paths = request.searchPaths.map(uri => FileUri.fsPath(uri)).filter(path => fs.existsSync(path));
            if (paths.length === 0) {
                this.finish(search);
                return;
            }
            include = [...paths, ...request.include];
        }
        const options: SearchInWorkspaceOptions = {
            matchCase: request.matchCase,
            matchWholeWord: request.wholeWord,
            useRegExp: request.regex,
            includeIgnored: request.includeIgnored,
            include,
            exclude: [...request.exclude],
            maxResults: request.maxResults,
            maxFileSize: `${Math.max(1, Math.round(request.maxFileSizeMb))}M`
        };
        try {
            const rgId = await this.ripgrep.search(request.text, [...request.rootUris], options);
            if (search.done) {
                // Cancelled while rg was starting.
                await this.ripgrep.cancel(rgId);
                return;
            }
            search.rgId = rgId;
            this.byRgId.set(rgId, search);
        } catch (error) {
            this.finish(search, error instanceof Error ? error.message : String(error));
        }
    }

    async cancel(searchId: number): Promise<void> {
        const search = this.searches.get(searchId);
        if (!search || search.done) {
            return;
        }
        const rgId = search.rgId;
        this.finish(search, undefined, false);
        if (rgId !== undefined) {
            await this.ripgrep.cancel(rgId);
        }
    }

    async changedFiles(rootUris: readonly string[]): Promise<string[]> {
        const result = new Set<string>();
        await Promise.all(rootUris.map(async rootUri => {
            const root = FileUri.fsPath(rootUri);
            const lists = await Promise.all([
                this.git(root, ['diff', '--name-only', '--relative', '-z', 'HEAD']),
                this.git(root, ['ls-files', '--others', '--exclude-standard', '-z'])
            ]);
            if (lists[0] === undefined) {
                // No commit yet: compare the work tree with the index instead.
                lists[0] = await this.git(root, ['diff', '--name-only', '--relative', '-z']);
            }
            for (const list of lists) {
                for (const path of (list ?? '').split('\0')) {
                    if (path) {
                        result.add(FileUri.create(`${root}/${path}`).toString());
                    }
                }
            }
        }));
        return Array.from(result).sort();
    }

    dispose(): void {
        for (const search of Array.from(this.searches.values())) {
            void this.cancel(search.id);
        }
        this.client = undefined;
        this.ripgrep.dispose();
    }

    // --------------------------------------------------------------- ripgrep client

    onResult(rgId: number, result: SearchInWorkspaceResult): void {
        const search = this.byRgId.get(rgId);
        if (!search || search.done || result.matches.length === 0) {
            return;
        }
        search.matches += result.matches.length;
        search.pending.push({ fileUri: result.fileUri, rootUri: result.root, matches: result.matches.map(toLineMatch) });
        this.scheduleFlush(search);
    }

    onDone(rgId: number, error?: string): void {
        const search = this.byRgId.get(rgId);
        if (search && !search.done) {
            this.finish(search, error);
        }
    }

    // --------------------------------------------------------------- internals

    protected attachToRipgrep(): void {
        if (!this.clientAttached) {
            this.clientAttached = true;
            this.ripgrep.setClient(this);
        }
    }

    protected scheduleFlush(search: RunningSearch): void {
        if (search.pending.length >= BATCH_MAX_FILES) {
            this.flush(search);
            return;
        }
        if (search.timer !== undefined) {
            return;
        }
        const wait = search.lastFlush === 0 ? 0 : Math.max(0, BATCH_INTERVAL_MS - (Date.now() - search.lastFlush));
        // setTimeout(0) still lets the rest of the current rg output chunk join the batch.
        search.timer = setTimeout(() => {
            search.timer = undefined;
            this.flush(search);
        }, wait);
    }

    protected flush(search: RunningSearch): void {
        if (search.timer !== undefined) {
            clearTimeout(search.timer);
            search.timer = undefined;
        }
        if (search.pending.length === 0) {
            return;
        }
        const batch = search.pending;
        search.pending = [];
        search.lastFlush = Date.now();
        this.client?.onBatch(search.id, batch);
    }

    protected finish(search: RunningSearch, error?: string, deliverPending = true): void {
        if (search.done) {
            return;
        }
        if (deliverPending) {
            this.flush(search);
        } else if (search.timer !== undefined) {
            clearTimeout(search.timer);
            search.timer = undefined;
        }
        search.done = true;
        this.searches.delete(search.id);
        if (search.rgId !== undefined) {
            this.byRgId.delete(search.rgId);
        }
        if (this.byChannel.get(search.channel) === search) {
            this.byChannel.delete(search.channel);
        }
        const max = search.request.maxResults;
        this.client?.onDone(search.id, { matches: search.matches, truncated: max !== undefined && search.matches >= max, error });
    }

    protected git(cwd: string, args: string[]): Promise<string | undefined> {
        return new Promise(resolve => {
            execFile('git', args, { cwd, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) => resolve(error ? undefined : stdout));
        });
    }
}
