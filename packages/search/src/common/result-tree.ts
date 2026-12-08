import type { FileMatches, LineMatch } from './search-protocol.js';
import { baseName, dirName, relativePath } from './uri-paths.js';

/**
 * Results of the Find tool window as a tree: folder → file → lines, or file → lines when
 * grouping by folder is off. Rows are flattened for a virtualized list.
 */
export type TreeRowKind = 'folder' | 'file' | 'line';

export interface TreeRow {
    readonly id: string;
    readonly kind: TreeRowKind;
    readonly depth: number;
    readonly label: string;
    /** Folder path next to a file name (flat mode), number of matches of a folder or file. */
    readonly detail?: string;
    readonly count?: number;
    readonly expandable: boolean;
    readonly expanded: boolean;
    readonly fileUri?: string;
    readonly matchIndex?: number;
    readonly match?: LineMatch;
}

export interface TreeViewState {
    readonly groupByFolder: boolean;
    /** Ids of collapsed folders and files; everything else is expanded. */
    readonly collapsed: ReadonlySet<string>;
}

export function folderId(rootUri: string, dir: string): string {
    return `d:${rootUri}|${dir}`;
}

export function fileId(fileUri: string): string {
    return `f:${fileUri}`;
}

export function lineId(fileUri: string, matchIndex: number): string {
    return `m:${fileUri}#${matchIndex}`;
}

interface FileEntry {
    readonly file: FileMatches;
    readonly path: string;
    readonly dir: string;
}

interface FolderGroup {
    readonly rootUri: string;
    readonly dir: string;
    readonly files: FileEntry[];
}

function compareText(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

function entriesOf(files: readonly FileMatches[]): FileEntry[] {
    return files.map(file => {
        const path = relativePath(file.rootUri, file.fileUri);
        return { file, path, dir: dirName(path) };
    });
}

function groupsOf(files: readonly FileMatches[]): FolderGroup[] {
    const groups = new Map<string, FolderGroup>();
    for (const entry of entriesOf(files)) {
        const key = folderId(entry.file.rootUri, entry.dir);
        let group = groups.get(key);
        if (!group) {
            group = { rootUri: entry.file.rootUri, dir: entry.dir, files: [] };
            groups.set(key, group);
        }
        group.files.push(entry);
    }
    const sorted = Array.from(groups.values()).sort((a, b) => compareText(a.rootUri, b.rootUri) || compareText(a.dir, b.dir));
    sorted.forEach(group => group.files.sort((a, b) => compareText(a.path, b.path)));
    return sorted;
}

/** Files in the order the tree shows them. */
export function orderedFiles(files: readonly FileMatches[], groupByFolder: boolean): FileMatches[] {
    if (groupByFolder) {
        return groupsOf(files).flatMap(group => group.files.map(entry => entry.file));
    }
    return entriesOf(files).sort((a, b) => compareText(a.path, b.path)).map(entry => entry.file);
}

function pushFile(rows: TreeRow[], entry: FileEntry, depth: number, state: TreeViewState, withDir: boolean): void {
    const id = fileId(entry.file.fileUri);
    const expanded = !state.collapsed.has(id);
    rows.push({
        id, kind: 'file', depth, label: baseName(entry.file.fileUri), detail: withDir ? entry.dir : undefined,
        count: entry.file.matches.length, expandable: true, expanded, fileUri: entry.file.fileUri
    });
    if (expanded) {
        entry.file.matches.forEach((match, matchIndex) => rows.push({
            id: lineId(entry.file.fileUri, matchIndex), kind: 'line', depth: depth + 1, label: match.preview,
            expandable: false, expanded: false, fileUri: entry.file.fileUri, matchIndex, match
        }));
    }
}

export function buildTreeRows(files: readonly FileMatches[], state: TreeViewState): TreeRow[] {
    const rows: TreeRow[] = [];
    if (!state.groupByFolder) {
        entriesOf(files).sort((a, b) => compareText(a.path, b.path)).forEach(entry => pushFile(rows, entry, 0, state, true));
        return rows;
    }
    for (const group of groupsOf(files)) {
        const id = folderId(group.rootUri, group.dir);
        const expanded = !state.collapsed.has(id);
        const count = group.files.reduce((sum, entry) => sum + entry.file.matches.length, 0);
        rows.push({ id, kind: 'folder', depth: 0, label: group.dir || baseName(group.rootUri) || '/', count, expandable: true, expanded });
        if (expanded) {
            group.files.forEach(entry => pushFile(rows, entry, 1, state, false));
        }
    }
    return rows;
}

/** Results without the given row (Delete in the Find window): a folder, a file or one line. */
export function removeRow(files: readonly FileMatches[], id: string): FileMatches[] {
    if (id.startsWith('d:')) {
        const [rootUri, dir] = id.substring(2).split('|');
        return files.filter(file => !(file.rootUri === rootUri && dirName(relativePath(file.rootUri, file.fileUri)) === dir));
    }
    if (id.startsWith('f:')) {
        const uri = id.substring(2);
        return files.filter(file => file.fileUri !== uri);
    }
    if (id.startsWith('m:')) {
        const hash = id.lastIndexOf('#');
        const uri = id.substring(2, hash);
        const index = Number(id.substring(hash + 1));
        return files.flatMap(file => {
            if (file.fileUri !== uri) {
                return [file];
            }
            const matches = file.matches.filter((_match, matchIndex) => matchIndex !== index);
            return matches.length > 0 ? [{ ...file, matches }] : [];
        });
    }
    return [...files];
}

export interface Occurrence {
    readonly fileUri: string;
    readonly matchIndex: number;
    readonly match: LineMatch;
}

/**
 * The occurrence after (delta 1) or before (delta -1) the current one in tree order, for
 * Ctrl+Alt+↓/↑. Without a current one it starts at the first or last. Stops at the ends.
 */
export function stepOccurrence(files: readonly FileMatches[], groupByFolder: boolean, current: { fileUri: string; matchIndex: number } | undefined,
    delta: 1 | -1): Occurrence | undefined {
    const all: Occurrence[] = orderedFiles(files, groupByFolder)
        .flatMap(file => file.matches.map((match, matchIndex) => ({ fileUri: file.fileUri, matchIndex, match })));
    if (all.length === 0) {
        return undefined;
    }
    const index = current ? all.findIndex(entry => entry.fileUri === current.fileUri && entry.matchIndex === current.matchIndex) : -1;
    if (index === -1) {
        return delta > 0 ? all[0] : all[all.length - 1];
    }
    return all[index + delta];
}

export function countMatches(files: readonly FileMatches[]): number {
    return files.reduce((sum, file) => sum + file.matches.length, 0);
}
