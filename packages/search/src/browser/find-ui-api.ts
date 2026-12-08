import type URI from '@theia/core/lib/common/uri';

export type FindPopupMode = 'find' | 'replace';

export interface OpenPopupOptions {
    readonly mode: FindPopupMode;
    /** `performance.now()` when the command started, for the SearchPopupOpen measure. */
    readonly startedAt: number;
    /** Opens with the Directory scope set to this folder (Find in Folder from the Project tree). */
    readonly directory?: URI;
}

/**
 * What the lazily loaded UI module offers to the always-loaded contribution. Only types cross this
 * line at startup; the implementation is imported with `import()` on first use.
 */
export interface FindUi {
    openPopup(options: OpenPopupOptions): Promise<void>;
    /** Ctrl+Alt+↓ / ↑: next or previous occurrence of the active Find window tab, opened in an editor. */
    stepOccurrence(delta: 1 | -1): Promise<void>;
    hasOccurrences(): boolean;
}
