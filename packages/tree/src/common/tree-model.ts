/**
 * Pure model of the project tree: lazily loaded folders, expansion state, flattening into the row
 * list the virtualized view renders, compact middle packages and incremental updates from file
 * watcher events. No Theia imports: unit-tested in node, reusable outside Theia.
 *
 * Paths are POSIX paths relative to the project root; the root itself is ''.
 */
import { compareEntries } from './natural-sort.js';

export interface DirEntry {
    readonly name: string;
    readonly isDir: boolean;
}

export class TreeNode {
    /** Undefined until the folder was read: folders are read only when expanded. */
    children: TreeNode[] | undefined;
    expanded = false;

    constructor(
        readonly name: string,
        readonly path: string,
        readonly isDir: boolean,
        public parent: TreeNode | undefined
    ) { }
}

export function parentPath(path: string): string {
    const index = path.lastIndexOf('/');
    return index < 0 ? '' : path.substring(0, index);
}

export function baseName(path: string): string {
    return path.substring(path.lastIndexOf('/') + 1);
}

export function joinPath(parent: string, name: string): string {
    return parent ? `${parent}/${name}` : name;
}

/** Whether `path` is `ancestor` or lies inside it. */
export function isEqualOrDescendant(path: string, ancestor: string): boolean {
    return ancestor === '' || path === ancestor || path.startsWith(`${ancestor}/`);
}

/** Depth of a path: '' → 0, 'a' → 1, 'a/b' → 2. */
export function pathDepth(path: string): number {
    if (!path) {
        return 0;
    }
    let depth = 1;
    for (let index = 0; index < path.length; index++) {
        if (path.charCodeAt(index) === 47) {
            depth++;
        }
    }
    return depth;
}

export class ProjectTreeModel {

    readonly root: TreeNode;
    protected readonly nodes = new Map<string, TreeNode>();

    constructor(rootName: string) {
        this.root = new TreeNode(rootName, '', true, undefined);
        this.root.expanded = true;
        this.nodes.set('', this.root);
    }

    get(path: string): TreeNode | undefined {
        return this.nodes.get(path);
    }

    get size(): number {
        return this.nodes.size;
    }

    isLoaded(path: string): boolean {
        return !!this.nodes.get(path)?.children;
    }

    /**
     * Sets the children of a loaded folder. `entries` must already be in tree order. Nodes that
     * stay keep their state (expansion, loaded children); vanished ones are dropped with their
     * subtrees. Returns false if the folder is not in the model.
     */
    setChildren(path: string, entries: readonly DirEntry[]): boolean {
        const parent = this.nodes.get(path);
        if (!parent || !parent.isDir) {
            return false;
        }
        const previous = parent.children;
        const reuse = new Map<string, TreeNode>();
        if (previous) {
            for (const child of previous) {
                reuse.set(child.name, child);
            }
        }
        const children: TreeNode[] = new Array(entries.length);
        for (let index = 0; index < entries.length; index++) {
            const entry = entries[index];
            const existing = reuse.get(entry.name);
            if (existing && existing.isDir === entry.isDir) {
                reuse.delete(entry.name);
                children[index] = existing;
            } else {
                const childPath = path ? `${path}/${entry.name}` : entry.name;
                const node = new TreeNode(entry.name, childPath, entry.isDir, parent);
                if (existing) {
                    reuse.delete(entry.name);
                    this.forget(existing);
                }
                this.nodes.set(childPath, node);
                children[index] = node;
            }
        }
        for (const gone of reuse.values()) {
            this.forget(gone);
        }
        parent.children = children;
        return true;
    }

    /** Inserts a file or folder into a loaded parent at its sorted position. */
    add(path: string, isDir: boolean): boolean {
        if (!path || this.nodes.has(path)) {
            return false;
        }
        const parent = this.nodes.get(parentPath(path));
        if (!parent || !parent.children) {
            return false;
        }
        const node = new TreeNode(baseName(path), path, isDir, parent);
        const children = parent.children;
        let low = 0;
        let high = children.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (compareEntries(children[middle], node) < 0) {
                low = middle + 1;
            } else {
                high = middle;
            }
        }
        children.splice(low, 0, node);
        this.nodes.set(path, node);
        return true;
    }

    /** Removes a file or folder with everything below it. */
    remove(path: string): boolean {
        const node = this.nodes.get(path);
        if (!node || !node.parent) {
            return false;
        }
        const siblings = node.parent.children;
        if (siblings) {
            const index = siblings.indexOf(node);
            if (index >= 0) {
                siblings.splice(index, 1);
            }
        }
        this.forget(node);
        return true;
    }

    /** Drops the loaded children of a folder (e.g. after an error); it is read again on expand. */
    unload(path: string): void {
        const node = this.nodes.get(path);
        if (node?.children) {
            node.children.forEach(child => this.forget(child));
            node.children = undefined;
        }
    }

    setExpanded(path: string, expanded: boolean): boolean {
        const node = this.nodes.get(path);
        if (!node || !node.isDir || node.expanded === expanded || node === this.root) {
            return false;
        }
        node.expanded = expanded;
        return true;
    }

    collapseAll(): void {
        for (const node of this.nodes.values()) {
            if (node !== this.root) {
                node.expanded = false;
            }
        }
    }

    /** Paths of every folder that was read (root included), parents before children. */
    loadedPaths(): string[] {
        const result: string[] = [];
        const visit = (node: TreeNode): void => {
            if (!node.children) {
                return;
            }
            result.push(node.path);
            for (const child of node.children) {
                if (child.isDir) {
                    visit(child);
                }
            }
        };
        visit(this.root);
        return result;
    }

    /** Paths of expanded folders, parents before children. */
    expandedPaths(): string[] {
        const result: string[] = [];
        const visit = (node: TreeNode): void => {
            if (!node.children) {
                return;
            }
            for (const child of node.children) {
                if (child.isDir && child.expanded) {
                    result.push(child.path);
                    visit(child);
                }
            }
        };
        visit(this.root);
        return result;
    }

    protected forget(node: TreeNode): void {
        this.nodes.delete(node.path);
        if (node.children) {
            for (const child of node.children) {
                this.forget(child);
            }
        }
        node.parent = undefined;
    }
}

// ------------------------------------------------------------------ flattening

/** One visible row. With compact middle packages a row stands for a chain of folders. */
export interface FlatRow {
    /** The last node of the chain: its children are shown below the row. */
    readonly node: TreeNode;
    /** The first node of the chain (the node itself when not compacted). */
    readonly head: TreeNode;
    readonly depth: number;
    /** Name, or "a/b/c" for a compacted chain. */
    readonly label: string;
}

export interface FlattenOptions {
    /** Compact middle packages: a folder whose only child is a folder shares its row. */
    readonly compact: boolean;
}

/** Nodes of a row from head to tail. */
export function chainOf(row: FlatRow): TreeNode[] {
    const chain: TreeNode[] = [];
    let node: TreeNode | undefined = row.node;
    while (node) {
        chain.push(node);
        if (node === row.head) {
            break;
        }
        node = node.parent;
    }
    return chain.reverse();
}

export function isRowExpanded(row: FlatRow): boolean {
    if (!row.node.isDir) {
        return false;
    }
    for (let node: TreeNode | undefined = row.node; node; node = node.parent) {
        if (!node.expanded) {
            return false;
        }
        if (node === row.head) {
            break;
        }
    }
    return true;
}

/**
 * Tail of the compact chain starting at `head`: follows loaded folders whose only child is a
 * folder. Folders are compacted only once their content is known (they were read).
 */
export function compactTail(head: TreeNode): TreeNode {
    let tail = head;
    while (tail.children && tail.children.length === 1 && tail.children[0].isDir) {
        tail = tail.children[0];
    }
    return tail;
}

/** Visible rows in display order: children of expanded folders, the root itself is not a row. */
export function flatten(model: ProjectTreeModel, options: FlattenOptions): FlatRow[] {
    const rows: FlatRow[] = [];
    const visit = (parent: TreeNode, depth: number): void => {
        const children = parent.children;
        if (!children) {
            return;
        }
        for (let index = 0; index < children.length; index++) {
            const head = children[index];
            if (!head.isDir) {
                rows.push({ node: head, head, depth, label: head.name });
                continue;
            }
            let tail = head;
            let label = head.name;
            let expanded = head.expanded;
            if (options.compact) {
                while (tail.children && tail.children.length === 1 && tail.children[0].isDir) {
                    tail = tail.children[0];
                    label += `/${tail.name}`;
                    expanded = expanded && tail.expanded;
                }
            }
            rows.push({ node: tail, head, depth, label });
            if (expanded) {
                visit(tail, depth + 1);
            }
        }
    };
    visit(model.root, 0);
    return rows;
}

// ------------------------------------------------------------------ incremental updates

export type PathChangeType = 'added' | 'deleted' | 'updated';

export interface PathChange {
    readonly path: string;
    readonly type: PathChangeType;
    /** Known for changes made through the IDE (file operations); watcher events need a stat. */
    readonly isDir?: boolean;
}

export interface ChangePlan {
    /** Paths to remove from the model. */
    readonly removed: string[];
    /** Paths to insert; those without `isDir` need a stat first. */
    readonly added: { readonly path: string; readonly isDir?: boolean }[];
    /** Loaded folders with so many additions that reading them again is cheaper. */
    readonly reload: string[];
}

export interface PlanOptions {
    /** Above this many additions to one folder in a batch the folder is read again. */
    readonly maxAddsPerFolder: number;
    /** Names hidden from the tree (files.exclude). */
    readonly isExcluded?: (name: string) => boolean;
}

/**
 * Turns a batch of watcher events into model edits. Only folders that were read matter: events
 * below folders never expanded are ignored, so a big `npm install` costs nothing.
 */
export function planChanges(model: ProjectTreeModel, changes: readonly PathChange[], options: PlanOptions): ChangePlan {
    // The last event per path wins: an atomic save (delete + add) ends as "added" and is a no-op.
    const last = new Map<string, PathChange>();
    for (const change of changes) {
        if (change.path && change.type !== 'updated') {
            last.delete(change.path);
            last.set(change.path, change);
        }
    }
    const removed: string[] = [];
    const addsByParent = new Map<string, { path: string; isDir?: boolean }[]>();
    for (const change of last.values()) {
        const existing = model.get(change.path);
        if (change.type === 'deleted') {
            if (existing) {
                removed.push(change.path);
            }
            continue;
        }
        if (existing) {
            if (change.isDir === undefined || existing.isDir === change.isDir) {
                continue;
            }
            // A file replaced by a folder or vice versa.
            removed.push(change.path);
        }
        const parent = parentPath(change.path);
        if (!model.isLoaded(parent) || options.isExcluded?.(baseName(change.path))) {
            continue;
        }
        let list = addsByParent.get(parent);
        if (!list) {
            list = [];
            addsByParent.set(parent, list);
        }
        list.push({ path: change.path, isDir: change.isDir });
    }
    const added: { path: string; isDir?: boolean }[] = [];
    const reload: string[] = [];
    for (const [parent, list] of addsByParent) {
        if (list.length > options.maxAddsPerFolder) {
            reload.push(parent);
        } else {
            added.push(...list);
        }
    }
    return { removed, added, reload };
}

/**
 * Applies a plan. `kinds` gives the stat result for additions without `isDir` (path → isDir;
 * missing = the path is gone again). Removals go first, additions parents-first.
 * Returns whether the model changed.
 */
export function applyPlan(model: ProjectTreeModel, plan: ChangePlan, kinds: ReadonlyMap<string, boolean>): boolean {
    let changed = false;
    for (const path of plan.removed) {
        changed = model.remove(path) || changed;
    }
    const additions = [...plan.added].sort((a, b) => pathDepth(a.path) - pathDepth(b.path));
    for (const entry of additions) {
        const isDir = entry.isDir ?? kinds.get(entry.path);
        if (isDir !== undefined) {
            changed = model.add(entry.path, isDir) || changed;
        }
    }
    return changed;
}
