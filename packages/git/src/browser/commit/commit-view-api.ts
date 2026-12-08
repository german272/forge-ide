import type { interfaces } from '@theia/core/shared/inversify';
import type { Widget } from '@theia/core/lib/browser/widgets/widget';
import type { MenuPath } from '@theia/core/lib/common/menu';

/** Widget id of the Commit tool window (Theia restores it through the WidgetManager). */
export const COMMIT_VIEW_ID = 'forge-commit-view';

/** Context menu of the Commit tool window tree. */
export const COMMIT_VIEW_CONTEXT_MENU: MenuPath = ['forge-commit-view-context-menu'];

/** Context keys of the Commit tool window. */
export namespace CommitViewContextKeys {
    /** The changes tree of the Commit window has focus. */
    export const TREE_FOCUS = 'forgeCommitTreeFocus';
}

/** Commands of the Commit tool window (context menu, toolbar, keys inside the window). */
export namespace CommitViewCommands {
    export const COMMIT_FROM_MESSAGE = 'forge.git.commitView.commitFromMessage';
    export const SHOW_DIFF = 'forge.git.commitView.showDiff';
    export const JUMP_TO_SOURCE = 'forge.git.commitView.jumpToSource';
    export const ROLLBACK = 'forge.git.commitView.rollback';
    export const MOVE_TO_CHANGELIST = 'forge.git.commitView.moveToChangelist';
    export const NEW_CHANGELIST = 'forge.git.commitView.newChangelist';
    export const RENAME_CHANGELIST = 'forge.git.commitView.renameChangelist';
    export const DELETE_CHANGELIST = 'forge.git.commitView.deleteChangelist';
    export const SET_ACTIVE_CHANGELIST = 'forge.git.commitView.setActiveChangelist';
    export const ADD_TO_VCS = 'forge.git.commitView.addToVcs';
    export const REFRESH = 'forge.git.commitView.refresh';
}

/** The DI container, for the lazily loaded Commit UI to resolve its services from. */
export const CommitContainer = Symbol('CommitContainer');
export type CommitContainer = interfaces.Container;

/** What the eager contribution needs from the lazily loaded Commit window. */
export interface CommitView extends Widget {
    /** Moves focus into the commit message field. */
    focusMessage(): void;
    /** Commits the included changes (then opens the Push dialog with `push`). */
    commit(push: boolean): Promise<void>;
    /** Something is included in the next commit. */
    hasIncludedChanges(): boolean;
}

/** Entry of the lazy chunk (commit-ui.ts). */
export interface CommitUi {
    /** The single Commit window widget (created on first call). */
    getOrCreateView(): CommitView;
}
