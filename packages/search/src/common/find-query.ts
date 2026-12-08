import { parseFileMask } from './file-mask.js';
import type { QueryFlags } from './text-search.js';

/** Scopes of the popup's "Scope" tab. */
export type NamedScope = 'openFiles' | 'changedFiles' | 'recentlyChanged' | 'projectFilesNoTests';

export const NAMED_SCOPES: readonly { readonly id: NamedScope; readonly label: string }[] = [
    { id: 'openFiles', label: 'Open Files' },
    { id: 'changedFiles', label: 'Changed Files (Git)' },
    { id: 'recentlyChanged', label: 'Recently Changed Files' },
    { id: 'projectFilesNoTests', label: 'Project Files without Tests' }
];

export type ScopeKind = 'project' | 'directory' | 'scope';

/** Everything the popup's controls decide about a search. */
export interface FindQuery extends QueryFlags {
    readonly text: string;
    readonly maskEnabled: boolean;
    readonly mask: string;
    readonly scopeKind: ScopeKind;
    /** Directory scope: absolute path or a path relative to the first workspace root. */
    readonly directory: string;
    readonly recursive: boolean;
    readonly namedScope: NamedScope;
    /** Popup menu "Search in excluded files": ignores .gitignore, `search.exclude` and excluded folders. */
    readonly includeExcluded: boolean;
}

export const DEFAULT_QUERY: FindQuery = {
    text: '',
    matchCase: false,
    wholeWord: false,
    regex: false,
    maskEnabled: false,
    mask: '*.ts',
    scopeKind: 'project',
    directory: '',
    recursive: true,
    namedScope: 'openFiles',
    includeExcluded: false
};

/** Globs of test files and folders, for "Project Files without Tests". */
export const TEST_FILE_GLOBS: readonly string[] = [
    '*.spec.*', '*.test.*', '*.e2e.*', '*_test.*', '*_spec.*', 'test/', 'tests/', '__tests__/', '__mocks__/', 'e2e/', 'spec/'
];

export interface FilterSettings {
    /** `files.exclude` + `search.exclude` globs that are switched on. */
    readonly exclusionGlobs: readonly string[];
    /** Project folders never searched by default (`forge.search.excludedFolders`). */
    readonly excludedFolders: readonly string[];
}

export interface SearchFilters {
    readonly include: string[];
    readonly exclude: string[];
    readonly includeIgnored: boolean;
}

function unique(values: readonly string[]): string[] {
    return Array.from(new Set(values.map(value => value.trim()).filter(value => value.length > 0)));
}

export function searchFilters(query: FindQuery, settings: FilterSettings): SearchFilters {
    const mask = query.maskEnabled ? parseFileMask(query.mask) : { include: [], exclude: [] };
    const exclude = [...mask.exclude];
    if (!query.includeExcluded) {
        exclude.push(...settings.exclusionGlobs, ...settings.excludedFolders);
    }
    if (query.scopeKind === 'scope' && query.namedScope === 'projectFilesNoTests') {
        exclude.push(...TEST_FILE_GLOBS);
    }
    return { include: unique(mask.include), exclude: unique(exclude), includeIgnored: query.includeExcluded };
}

/** Whether two queries give the same results (so a toggle that changes nothing does not rerun). */
export function sameSearch(a: FindQuery, b: FindQuery): boolean {
    return a.text === b.text && a.matchCase === b.matchCase && a.wholeWord === b.wholeWord && a.regex === b.regex
        && a.maskEnabled === b.maskEnabled && (!a.maskEnabled || a.mask === b.mask)
        && a.scopeKind === b.scopeKind && a.includeExcluded === b.includeExcluded
        && (a.scopeKind !== 'directory' || (a.directory === b.directory && a.recursive === b.recursive))
        && (a.scopeKind !== 'scope' || a.namedScope === b.namedScope);
}

/** Restores the remembered options (not the text) from storage, falling back to defaults per field. */
export function parseStoredQuery(raw: string | null | undefined): FindQuery {
    if (!raw) {
        return DEFAULT_QUERY;
    }
    try {
        const value: unknown = JSON.parse(raw);
        if (typeof value !== 'object' || value === null) {
            return DEFAULT_QUERY;
        }
        const stored = value as Record<string, unknown>;
        const bool = (key: keyof FindQuery): boolean => typeof stored[key] === 'boolean' ? stored[key] as boolean : DEFAULT_QUERY[key] as boolean;
        const text = (key: keyof FindQuery): string => typeof stored[key] === 'string' ? stored[key] as string : DEFAULT_QUERY[key] as string;
        const scopeKind = ['project', 'directory', 'scope'].includes(String(stored.scopeKind)) ? stored.scopeKind as ScopeKind : DEFAULT_QUERY.scopeKind;
        const namedScope = NAMED_SCOPES.some(scope => scope.id === stored.namedScope) ? stored.namedScope as NamedScope : DEFAULT_QUERY.namedScope;
        return {
            text: '',
            matchCase: bool('matchCase'), wholeWord: bool('wholeWord'), regex: bool('regex'),
            maskEnabled: bool('maskEnabled'), mask: text('mask'),
            scopeKind, directory: text('directory'), recursive: bool('recursive'), namedScope,
            includeExcluded: bool('includeExcluded')
        };
    } catch {
        return DEFAULT_QUERY;
    }
}

/** Title of a Find window tab, WebStorm style. */
export function queryTitle(query: FindQuery, replace?: string): string {
    const what = replace === undefined ? `'${query.text}'` : `'${query.text}' → '${replace}'`;
    const where = query.scopeKind === 'project' ? 'Project'
        : query.scopeKind === 'directory' ? `Directory ${query.directory || '/'}`
            : NAMED_SCOPES.find(scope => scope.id === query.namedScope)?.label ?? 'Scope';
    return `${what} in ${where}`;
}
