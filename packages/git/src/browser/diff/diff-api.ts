import type { EditorWidget } from '@theia/editor/lib/browser/editor-widget';
import type { GitRepository } from '../../common/git-protocol.js';
import type { GitOpenDiffArgs } from '../git-frontend-api.js';

/** The DI container, for the lazily loaded diff and gutter chunks to resolve their services from. */
export const DiffContainer = Symbol('ForgeDiffContainer');

/** What the startup part hands to the lazily loaded chunks. */
export interface DiffUiHooks {
    /** Sets ForgeGitContextKeys.DIFF_FOCUS (F7 / Shift+F7 bindings). */
    setDiffFocus(focused: boolean): void;
}

/** The diff editor UI (ui/diff-ui.ts, loaded on the first Forge diff editor). */
export interface DiffUi {
    /**
     * Adds the toolbar, hunk checkboxes and navigation to a Forge diff editor; again for the same widget
     * only applies the new arguments (e.g. reveals `args.line`).
     */
    attach(widget: EditorWidget, args: GitOpenDiffArgs): void;
    isAttached(widget: EditorWidget): boolean;
    /** Only the WebStorm look (colours, ribbons) for other diff editors: Compare With, Local History, shelves. */
    attachLook(widget: EditorWidget): void;
    /** F7 / Shift+F7. */
    navigate(widget: EditorWidget, direction: 1 | -1): void;
}

/** The change gutter of normal editors (ui/gutter-ui.ts, loaded on the first editor of a file in a repository). */
export interface GutterUi {
    /** Idempotent per widget; detaches itself when the widget is disposed. */
    attach(widget: EditorWidget, repository: GitRepository): void;
    isAttached(widget: EditorWidget): boolean;
}
