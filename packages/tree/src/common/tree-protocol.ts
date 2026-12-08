import { GitStatusEntry } from './git-status.js';

/**
 * JSON-RPC service of the project tree backend: directory listings and the stage-2 git status.
 * Everything that touches the disk or spawns processes runs in the backend.
 */
export const FORGE_TREE_SERVICE_PATH = '/services/forge-tree';

export const ForgeTreeServer = Symbol('ForgeTreeServer');

/** Kind codes in {@link DirListing.kinds} and {@link ForgeTreeServer.stat}. */
export const EntryKindCode = {
    Dir: 'd',
    File: 'f',
    Missing: '-'
} as const;

/**
 * Children of one folder, already in tree order (folders first, natural sort). Compact on the
 * wire: names plus one kind character per entry ('d' folder — symlinks to folders included —
 * 'f' anything else), so 10 000 entries are a single small message.
 */
export interface DirListing {
    /** Folder path relative to the root, as requested. */
    readonly path: string;
    readonly names: string[];
    readonly kinds: string;
    /** Set when the folder could not be read (missing, no access); names are empty then. */
    readonly error?: string;
    /** The folder has more entries than {@link ReadDirsOptions.maxEntries}; names are empty then. */
    readonly truncated?: boolean;
}

export interface ReadDirsOptions {
    /**
     * Return listings only for folders with at most this many entries (others come back with
     * `truncated`). Used to peek for compact chains without shipping big folders.
     */
    readonly maxEntries?: number;
}

export interface GitStatusSnapshot {
    /** False when the root is not inside a git work tree (or git is not installed). */
    readonly repository: boolean;
    readonly entries: GitStatusEntry[];
}

export interface ForgeTreeServer {
    /** Reads several folders of `root` (absolute file system path) in one round trip. */
    readDirs(root: string, paths: string[], options?: ReadDirsOptions): Promise<DirListing[]>;
    /** One kind character per path ('d', 'f' or '-' when it does not exist). */
    stat(root: string, paths: string[]): Promise<string>;
    /** `git status` of the work tree containing `root`, paths relative to `root`. */
    gitStatus(root: string): Promise<GitStatusSnapshot>;
}
