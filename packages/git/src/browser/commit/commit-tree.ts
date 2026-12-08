import type { GitChangeKind } from '../../common/git-protocol.js';
import { relativeTo } from '../core/git-paths.js';
import type { FileInclusion } from './commit-selection-model.js';

/**
 * Pure model of the Commit tool window tree: changelists → (repositories) → (folders) → files, flattened
 * into rows for the virtualized list, with tri-state checkboxes aggregated from the files below.
 */

/** Pseudo changelist id of the Unversioned Files group. */
export const UNVERSIONED_LIST_ID = '__unversioned__';

export interface CommitTreeFile {
    /** Absolute path. */
    readonly path: string;
    /** Repository root (absolute). */
    readonly repo: string;
    readonly repoName: string;
    /** Repository-relative path. */
    readonly relPath: string;
    readonly origPath?: string;
    readonly kind: GitChangeKind;
    /** Porcelain XY letters of the change (identity of the change for the selection). */
    readonly xy: string;
    /** Changelist id, or UNVERSIONED_LIST_ID. */
    readonly listId: string;
}

export interface CommitTreeList {
    readonly id: string;
    readonly name: string;
    readonly active: boolean;
}

export interface CommitTreeOptions {
    readonly groupByDirectory: boolean;
    /** Ids of collapsed group rows. */
    readonly collapsed: ReadonlySet<string>;
    readonly inclusion: (path: string) => FileInclusion;
    /** Folder labels are relative to this root (the project root) when a file is inside it. */
    readonly projectRoot?: string;
}

export type CommitRowType = 'changelist' | 'unversioned' | 'repo' | 'folder' | 'file';
export type CheckState = 'true' | 'false' | 'mixed';

export interface CommitRow {
    readonly id: string;
    readonly type: CommitRowType;
    readonly depth: number;
    readonly label: string;
    /** Grey text after the label: folder of a file, file count of a group. */
    readonly description: string;
    readonly expandable: boolean;
    readonly expanded: boolean;
    readonly check: CheckState;
    /** The changelist (or UNVERSIONED_LIST_ID) the row is in. */
    readonly listId: string;
    /** Absolute paths of the files at or below this row. */
    readonly files: readonly string[];
    /** File rows only. */
    readonly file?: CommitTreeFile;
    /** Changelist rows: the active one. */
    readonly active?: boolean;
}

/** Russian plural form: 1 файл, 2 файла, 5 файлов. */
export function pluralRu(count: number, one: string, few: string, many: string): string {
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (mod10 === 1 && mod100 !== 11) {
        return one;
    }
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
        return few;
    }
    return many;
}

/** «3 из 4 файлов» uses the genitive after «из»: «из 1 файла», otherwise «из N файлов». */
export function genitiveRu(count: number, one: string, many: string): string {
    return count % 10 === 1 && count % 100 !== 11 ? one : many;
}

export function filesLabel(count: number): string {
    return `${count} ${pluralRu(count, 'файл', 'файла', 'файлов')}`;
}

/** The summary line under the commit buttons: «3 из 4 файлов · 7 из 9 хунков». */
export function summaryText(includedFiles: number, totalFiles: number, hunks?: { readonly included: number; readonly total: number }): string {
    let text = `${includedFiles} из ${totalFiles} ${genitiveRu(totalFiles, 'файла', 'файлов')}`;
    if (hunks && hunks.total > 0) {
        text += ` · ${hunks.included} из ${hunks.total} ${genitiveRu(hunks.total, 'хунка', 'хунков')}`;
    }
    return text;
}

export function aggregateCheck(files: readonly string[], inclusion: (path: string) => FileInclusion): CheckState {
    let all = 0;
    let none = 0;
    for (const file of files) {
        const state = inclusion(file);
        if (state === 'all') {
            all++;
        } else if (state === 'none') {
            none++;
        } else {
            return 'mixed';
        }
        if (all > 0 && none > 0) {
            return 'mixed';
        }
    }
    if (files.length === 0 || none === files.length) {
        return 'false';
    }
    return all === files.length ? 'true' : 'mixed';
}

function checkOfFile(state: FileInclusion): CheckState {
    return state === 'all' ? 'true' : state === 'none' ? 'false' : 'mixed';
}

function compareNames(a: string, b: string): number {
    const lower = a.toLowerCase().localeCompare(b.toLowerCase());
    return lower !== 0 ? lower : a.localeCompare(b);
}

function baseName(path: string): string {
    return path.substring(path.lastIndexOf('/') + 1);
}

function dirName(path: string): string {
    const index = path.lastIndexOf('/');
    return index < 0 ? '' : path.substring(0, index);
}

interface FolderNode {
    /** Display label (compacted chains: "src/modules/user"). */
    label: string;
    /** Path relative to the display root, used in the row id. */
    path: string;
    readonly folders: Map<string, FolderNode>;
    readonly files: { readonly file: CommitTreeFile; readonly displayPath: string }[];
}

function newFolder(label: string, path: string): FolderNode {
    return { label, path, folders: new Map(), files: [] };
}

/** Folder of a file for display: relative to the project root when inside it, else to the repository. */
function displayPathOf(file: CommitTreeFile, projectRoot: string | undefined, perRepo: boolean): string {
    if (!perRepo && projectRoot) {
        const relative = relativeTo(projectRoot, file.path);
        if (relative !== undefined && relative !== '') {
            return relative;
        }
    }
    return file.relPath;
}

/** Merges folders that only contain one folder ("src" → "src/app"). */
function compact(node: FolderNode): void {
    for (const child of node.folders.values()) {
        compact(child);
    }
    const merged = new Map<string, FolderNode>();
    for (const [key, child] of node.folders) {
        let current = child;
        while (current.files.length === 0 && current.folders.size === 1) {
            const only = current.folders.values().next().value as FolderNode;
            current = { ...only, label: `${current.label}/${only.label}` };
        }
        merged.set(key, current);
    }
    node.folders.clear();
    for (const [key, child] of merged) {
        node.folders.set(key, child);
    }
}

function collectFiles(node: FolderNode, into: string[]): string[] {
    for (const folder of node.folders.values()) {
        collectFiles(folder, into);
    }
    for (const entry of node.files) {
        into.push(entry.file.path);
    }
    return into;
}

/**
 * Builds the visible rows. `lists` are the changelists in display order (all shown, also empty ones);
 * files of unknown lists go to the active one. Unversioned files form their own group at the end.
 */
export function buildCommitRows(lists: readonly CommitTreeList[], files: readonly CommitTreeFile[], options: CommitTreeOptions): CommitRow[] {
    const rows: CommitRow[] = [];
    const activeId = lists.find(list => list.active)?.id ?? lists[0]?.id;
    const byList = new Map<string, CommitTreeFile[]>();
    for (const file of files) {
        const listId = file.listId === UNVERSIONED_LIST_ID || lists.some(list => list.id === file.listId) ? file.listId : activeId;
        if (listId === undefined) {
            continue;
        }
        const bucket = byList.get(listId) ?? [];
        bucket.push(file);
        byList.set(listId, bucket);
    }
    const repoRoots = new Set(files.map(file => file.repo));
    const perRepo = repoRoots.size > 1;

    const groups: { readonly id: string; readonly type: 'changelist' | 'unversioned'; readonly label: string; readonly active: boolean }[] =
        lists.map(list => ({ id: list.id, type: 'changelist' as const, label: list.name, active: list.id === activeId }));
    if ((byList.get(UNVERSIONED_LIST_ID) ?? []).length > 0) {
        groups.push({ id: UNVERSIONED_LIST_ID, type: 'unversioned', label: 'Unversioned Files', active: false });
    }

    for (const group of groups) {
        const listFiles = byList.get(group.id) ?? [];
        const rowId = `list:${group.id}`;
        const expanded = !options.collapsed.has(rowId);
        const paths = listFiles.map(file => file.path);
        let description = filesLabel(listFiles.length);
        if (group.active && lists.length > 1) {
            description += ' · активный';
        }
        rows.push({
            id: rowId,
            type: group.type,
            depth: 0,
            label: group.label,
            description,
            expandable: listFiles.length > 0,
            expanded,
            check: aggregateCheck(paths, options.inclusion),
            listId: group.id,
            files: paths,
            active: group.active
        });
        if (!expanded || listFiles.length === 0) {
            continue;
        }
        if (perRepo) {
            const repos = Array.from(new Set(listFiles.map(file => file.repo))).sort(compareNames);
            for (const repo of repos) {
                const repoFiles = listFiles.filter(file => file.repo === repo);
                const repoRowId = `repo:${group.id}:${repo}`;
                const repoExpanded = !options.collapsed.has(repoRowId);
                const repoPaths = repoFiles.map(file => file.path);
                rows.push({
                    id: repoRowId,
                    type: 'repo',
                    depth: 1,
                    label: repoFiles[0].repoName,
                    description: filesLabel(repoFiles.length),
                    expandable: true,
                    expanded: repoExpanded,
                    check: aggregateCheck(repoPaths, options.inclusion),
                    listId: group.id,
                    files: repoPaths
                });
                if (repoExpanded) {
                    pushFiles(rows, repoFiles, 2, `${group.id}:${repo}`, group.id, options, true);
                }
            }
        } else {
            pushFiles(rows, listFiles, 1, group.id, group.id, options, false);
        }
    }
    return rows;
}

function pushFiles(
    rows: CommitRow[], files: readonly CommitTreeFile[], depth: number, scope: string, listId: string, options: CommitTreeOptions, perRepo: boolean
): void {
    const entries = files.map(file => ({ file, displayPath: displayPathOf(file, options.projectRoot, perRepo) }));
    if (!options.groupByDirectory) {
        entries.sort((a, b) => compareNames(baseName(a.displayPath), baseName(b.displayPath)) || compareNames(a.displayPath, b.displayPath));
        for (const entry of entries) {
            rows.push(fileRow(entry.file, depth, dirName(entry.displayPath), listId, options));
        }
        return;
    }
    const root = newFolder('', '');
    for (const entry of entries) {
        const folders = dirName(entry.displayPath);
        let node = root;
        if (folders) {
            let path = '';
            for (const segment of folders.split('/')) {
                path = path ? `${path}/${segment}` : segment;
                let child = node.folders.get(segment);
                if (!child) {
                    child = newFolder(segment, path);
                    node.folders.set(segment, child);
                }
                node = child;
            }
        }
        node.files.push(entry);
    }
    compact(root);
    pushFolder(rows, root, depth, scope, listId, options);
}

function pushFolder(rows: CommitRow[], node: FolderNode, depth: number, scope: string, listId: string, options: CommitTreeOptions): void {
    const folders = Array.from(node.folders.values()).sort((a, b) => compareNames(a.label, b.label));
    for (const folder of folders) {
        const id = `dir:${scope}:${folder.path}`;
        const expanded = !options.collapsed.has(id);
        const paths = collectFiles(folder, []);
        rows.push({
            id,
            type: 'folder',
            depth,
            label: folder.label,
            description: filesLabel(paths.length),
            expandable: true,
            expanded,
            check: aggregateCheck(paths, options.inclusion),
            listId,
            files: paths
        });
        if (expanded) {
            pushFolder(rows, folder, depth + 1, scope, listId, options);
        }
    }
    const files = [...node.files].sort((a, b) => compareNames(baseName(a.displayPath), baseName(b.displayPath)));
    for (const entry of files) {
        rows.push(fileRow(entry.file, depth, '', listId, options));
    }
}

function fileRow(file: CommitTreeFile, depth: number, description: string, listId: string, options: CommitTreeOptions): CommitRow {
    return {
        id: `file:${file.path}`,
        type: 'file',
        depth,
        label: baseName(file.path),
        description: file.origPath && file.kind === 'renamed' ? `${description}${description ? ' · ' : ''}← ${baseName(file.origPath)}` : description,
        expandable: false,
        expanded: false,
        check: checkOfFile(options.inclusion(file.path)),
        listId,
        files: [file.path],
        file
    };
}

/** All group row ids of a full (nothing collapsed) tree: Collapse All puts them all into `collapsed`. */
export function allGroupIds(rows: readonly CommitRow[]): string[] {
    return rows.filter(row => row.expandable).map(row => row.id);
}
