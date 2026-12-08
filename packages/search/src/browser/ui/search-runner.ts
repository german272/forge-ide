import URI from '@theia/core/lib/common/uri';
import { FileStat } from '@theia/filesystem/lib/common/files';
import { FindQuery, searchFilters } from '../../common/find-query.js';
import { globToRegExp, passesFilters } from '../../common/glob.js';
import {
    DEFAULT_EXCLUDED_FOLDERS, DEFAULT_MAX_FILE_SIZE_MB, EXCLUDED_FOLDERS_PREFERENCE, MAX_FILE_SIZE_PREFERENCE
} from '../../common/search-preferences.js';
import { FileMatches, SearchDone, SearchRequest } from '../../common/search-protocol.js';
import { buildSearchRegExp, findLineMatches } from '../../common/text-search.js';
import { relativePath, rootOf } from '../../common/uri-paths.js';
import { FindServices } from './find-services.js';

export interface RunCallbacks {
    /** Files with matches; the first call may come synchronously (unsaved buffers). */
    onResults(files: FileMatches[]): void;
    onDone(done: SearchDone): void;
}

export interface RunHandle {
    cancel(): void;
}

interface Scope {
    /** Explicit files or folders to search, or undefined for the whole project. */
    readonly paths?: string[];
    /** Whether a file (URI) belongs to the scope, for unsaved buffers. */
    contains(fileUri: string): boolean;
}

/**
 * Runs one query: ripgrep in the backend for files on disk, plus the text of unsaved editors in
 * the renderer (only dirty models, which are few). Files with unsaved changes are taken from the
 * buffer and dropped from the backend results.
 */
export class SearchRunner {

    constructor(protected readonly services: FindServices) { }

    rootUris(): string[] {
        return this.services.workspaceService.tryGetRoots().map(root => root.resource.toString());
    }

    /** Directory scope input → folder URI (absolute path, or relative to the first root). */
    resolveDirectory(directory: string): string | undefined {
        const roots = this.rootUris();
        const trimmed = directory.trim().replace(/\/+$/, '');
        if (trimmed.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(trimmed)) {
            return URI.fromFilePath(trimmed).toString();
        }
        if (roots.length === 0) {
            return undefined;
        }
        return trimmed && trimmed !== '.' ? new URI(roots[0]).resolve(trimmed).toString() : roots[0];
    }

    async run(query: FindQuery, channel: string, maxResults: number | undefined, callbacks: RunCallbacks): Promise<RunHandle> {
        let cancelled = false;
        let searchId: number | undefined;
        const handle: RunHandle = {
            cancel: () => {
                cancelled = true;
                if (searchId !== undefined) {
                    this.services.client.release(searchId);
                    void this.services.server.cancel(searchId);
                }
            }
        };
        const regex = buildSearchRegExp(query.text, query);
        if (typeof regex === 'string') {
            callbacks.onDone({ matches: 0, truncated: false, error: query.text ? regex : undefined });
            return handle;
        }
        const roots = this.rootUris();
        const filters = searchFilters(query, {
            exclusionGlobs: this.services.filterService.getExclusionGlobs(),
            excludedFolders: this.services.preferences.get<string[]>(EXCLUDED_FOLDERS_PREFERENCE, [...DEFAULT_EXCLUDED_FOLDERS])
        });
        const include = filters.include.map(globToRegExp);
        const exclude = filters.exclude.map(globToRegExp);
        const passes = (fileUri: string) => passesFilters(relativePath(rootOf(fileUri, roots), fileUri), include, exclude);

        const scope = await this.scopeOf(query, roots, passes);
        if (cancelled) {
            return handle;
        }
        if (scope.paths && scope.paths.length === 0) {
            callbacks.onDone({ matches: 0, truncated: false });
            return handle;
        }

        // Unsaved buffers first: they are already in memory and win over the disk content.
        const fromBuffers = new Set<string>();
        const bufferResults: FileMatches[] = [];
        let bufferMatches = 0;
        for (const model of this.services.textModelService.models) {
            const uri = model.uri;
            if (!model.dirty || !uri.startsWith('file:') || !scope.contains(uri) || !passes(uri)) {
                continue;
            }
            fromBuffers.add(uri);
            const matches = findLineMatches(model.getText(), regex, maxResults);
            if (matches.length > 0) {
                bufferMatches += matches.length;
                bufferResults.push({ fileUri: uri, rootUri: rootOf(uri, roots), matches });
            }
        }
        if (bufferResults.length > 0) {
            callbacks.onResults(bufferResults);
        }

        const request: SearchRequest = {
            channel,
            text: query.text,
            matchCase: query.matchCase,
            wholeWord: query.wholeWord,
            regex: query.regex,
            rootUris: roots,
            searchPaths: scope.paths,
            include: filters.include,
            exclude: filters.exclude,
            includeIgnored: filters.includeIgnored,
            maxResults,
            maxFileSizeMb: this.services.preferences.get<number>(MAX_FILE_SIZE_PREFERENCE, DEFAULT_MAX_FILE_SIZE_MB)
        };
        searchId = this.services.client.register({
            onBatch: batch => {
                if (!cancelled) {
                    const fresh = fromBuffers.size === 0 ? batch : batch.filter(file => !fromBuffers.has(file.fileUri));
                    if (fresh.length > 0) {
                        callbacks.onResults(fresh);
                    }
                }
            },
            onDone: done => {
                if (!cancelled) {
                    callbacks.onDone({ ...done, matches: done.matches + bufferMatches });
                }
            }
        });
        this.services.server.search(searchId, request).catch(error => {
            if (!cancelled) {
                callbacks.onDone({ matches: bufferMatches, truncated: false, error: error instanceof Error ? error.message : String(error) });
            }
        });
        return handle;
    }

    protected async scopeOf(query: FindQuery, roots: string[], passes: (fileUri: string) => boolean): Promise<Scope> {
        const inRoots = (uri: string) => rootOf(uri, roots) !== '';
        if (query.scopeKind === 'project' || (query.scopeKind === 'scope' && query.namedScope === 'projectFilesNoTests')) {
            return { contains: inRoots };
        }
        if (query.scopeKind === 'directory') {
            const folder = this.resolveDirectory(query.directory);
            if (!folder) {
                return { paths: [], contains: () => false };
            }
            const prefix = folder.endsWith('/') ? folder : folder + '/';
            if (query.recursive) {
                return { paths: [folder], contains: uri => uri.startsWith(prefix) };
            }
            const files = await this.childFiles(folder);
            return { paths: files.filter(passes), contains: uri => uri.startsWith(prefix) && !uri.substring(prefix.length).includes('/') };
        }
        const files = await this.namedScopeFiles(query, roots);
        const listed = new Set(files);
        return { paths: files.filter(passes), contains: uri => listed.has(uri) };
    }

    protected async namedScopeFiles(query: FindQuery, roots: string[]): Promise<string[]> {
        switch (query.namedScope) {
            case 'openFiles':
                return Array.from(new Set(this.services.editorManager.all
                    .map(editor => editor.getResourceUri()?.toString())
                    .filter((uri): uri is string => !!uri && uri.startsWith('file:'))));
            case 'changedFiles':
                return roots.length > 0 ? this.services.server.changedFiles(roots) : [];
            case 'recentlyChanged':
                return [...this.services.recentFiles.files];
            default:
                return [];
        }
    }

    protected async childFiles(folder: string): Promise<string[]> {
        try {
            const stat: FileStat = await this.services.fileService.resolve(new URI(folder));
            return (stat.children ?? []).filter(child => child.isFile).map(child => child.resource.toString());
        } catch {
            return [];
        }
    }
}
