/**
 * Local History RPC (stage 6): file snapshots on every save and before Git operations, independent of Git.
 * Backend: one LocalHistoryServer per backend (the store is shared by every project frontend), served at
 * {@link LOCAL_HISTORY_PATH}. Paths are absolute file system paths.
 */

export const LOCAL_HISTORY_PATH = '/services/forge-local-history';

/** Read-only revision contents: `forge-local-history:<absolute path>?rev=<revision id>`. */
export const LOCAL_HISTORY_SCHEME = 'forge-local-history';

/**
 * - `save`: the file as it was on disk (after a save, or before the first edit of a session);
 * - `before-operation`: before a Git operation or a revert (label «Before Checkout»…);
 * - `label`: a user label (Put Label…).
 */
export type LocalHistoryKind = 'save' | 'label' | 'before-operation';

export interface LocalHistoryRevision {
    /** Unique within the file's history. */
    readonly id: string;
    /** Epoch ms. */
    readonly time: number;
    readonly kind: LocalHistoryKind;
    readonly label?: string;
    /** Content size in bytes; undefined for a label without content. */
    readonly size?: number;
    readonly binary?: boolean;
    /** False for a project label older than every content revision of the file. */
    readonly hasContent: boolean;
}

export const LocalHistoryServer = Symbol('LocalHistoryServer');
export interface LocalHistoryServer {
    /**
     * Snapshots the files as they are on disk now (missing, ignored or too large ones are skipped; identical
     * consecutive content is stored once). `label` marks a `before-operation` snapshot. Never rejects.
     */
    snapshot(files: string[], label?: string): Promise<void>;
    /** The file's revisions, newest first, with the labels of the projects that contain it. */
    getHistory(path: string): Promise<LocalHistoryRevision[]>;
    /** Text content of a revision; undefined when unknown, missing or binary. */
    getContent(path: string, revisionId: string): Promise<string | undefined>;
    /**
     * A project label (WebStorm's Put Label): a marker in the history of every file under `projectRoot`;
     * `files` (optional, e.g. the open editors) are snapshotted under the label too.
     */
    putLabel(projectRoot: string, label: string, files?: string[]): Promise<void>;
    /**
     * Writes the revision back to the file (the current content is snapshotted first). The frontend applies
     * text revisions through the open document instead (so Ctrl+Z works); this is the fallback and binaries.
     */
    revert(path: string, revisionId: string): Promise<boolean>;
}
