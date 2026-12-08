import type { RpcServer } from '@theia/core/lib/common/messaging/proxy-factory';

/** RPC path of the Forge search backend (ripgrep from @theia/search-in-workspace, batched). */
export const FORGE_SEARCH_PATH = '/services/forge-search';

/** One occurrence. Columns count UTF-16 code units, like Monaco. */
export interface LineMatch {
    /** 1-based line number. */
    readonly line: number;
    /** 0-based column of the match in the full line. */
    readonly column: number;
    readonly length: number;
    /** Text shown in result lists: the line, or a window around the match for very long lines. */
    readonly preview: string;
    /** 0-based column of the match inside `preview`. */
    readonly previewColumn: number;
}

export interface FileMatches {
    /** File URI as a string (`file:///…`). */
    readonly fileUri: string;
    /** Workspace root the file belongs to (`file:///…`), or '' when outside every root. */
    readonly rootUri: string;
    readonly matches: readonly LineMatch[];
}

export interface SearchRequest {
    /**
     * Searches of one channel replace each other: a new search cancels the running one (and kills its
     * rg process). The popup and every Find window tab use their own channel.
     */
    readonly channel: string;
    readonly text: string;
    readonly matchCase: boolean;
    readonly wholeWord: boolean;
    readonly regex: boolean;
    /** Folders to search (`file:///…`). */
    readonly rootUris: readonly string[];
    /**
     * When set, only these files or folders are searched (Directory scope, Open Files…); `rootUris`
     * then only decide which root a result belongs to. Masks are not applied to listed files.
     */
    readonly searchPaths?: readonly string[];
    /** Globs relative to a search root (`**` prefixed by the backend unless already rooted). */
    readonly include: readonly string[];
    readonly exclude: readonly string[];
    /** Also search .gitignored and hidden files. */
    readonly includeIgnored: boolean;
    /** Stop after this many matches. */
    readonly maxResults?: number;
    /** Files above this size are skipped. */
    readonly maxFileSizeMb: number;
}

export interface SearchDone {
    readonly matches: number;
    /** `maxResults` was reached and the search stopped early. */
    readonly truncated: boolean;
    readonly error?: string;
}

export interface ForgeSearchClient {
    /** A batch of files with matches, in the order ripgrep found them. */
    onBatch(searchId: number, batch: FileMatches[]): void;
    /** No more batches for this search (also after a cancel). */
    onDone(searchId: number, done: SearchDone): void;
}

export const ForgeSearchServer = Symbol('ForgeSearchServer');
export interface ForgeSearchServer extends RpcServer<ForgeSearchClient> {
    /** Starts a search; the id is chosen by the client so batches can never arrive before it is known. */
    search(searchId: number, request: SearchRequest): Promise<void>;
    cancel(searchId: number): Promise<void>;
    /** Files changed in git (modified, staged and untracked, not ignored) under the given roots, as URIs. */
    changedFiles(rootUris: readonly string[]): Promise<string[]>;
}
