import { injectable } from '@theia/core/shared/inversify';
import type { MenuPath } from '@theia/core/lib/common/menu';
import { Emitter, Event } from '@theia/core/lib/common/event';
import type { GitShelf, GitStashEntry } from '../../common/git-advanced-protocol.js';
import type { GitToolWindowTabView } from '../branches/branches-api.js';

/**
 * Symbols and small types of stash-frontend-module (stage 6 «Stash / Shelf»). Everything here is tiny and
 * loaded at startup; the tabs, dialogs and actions are a lazily loaded chunk (`ui/stash-ui.ts`).
 */

/** The DI container, for the lazily loaded UI to resolve its services from. */
export const StashContainer = Symbol('StashContainer');

/** Commands of the Stash / Shelf tabs (toolbar, context menu, palette). Ids are local to this module. */
export namespace StashTabCommands {
    export const APPLY = 'forge.git.stash.apply';
    export const POP = 'forge.git.stash.pop';
    export const DROP = 'forge.git.stash.drop';
    export const CLEAR = 'forge.git.stash.clear';
    export const UNSTASH_AS_BRANCH = 'forge.git.stash.branch';
    export const UNSHELVE = 'forge.git.shelf.unshelve';
    export const DELETE_SHELF = 'forge.git.shelf.delete';
    export const RENAME_SHELF = 'forge.git.shelf.rename';
}

export const STASH_CONTEXT_MENU: MenuPath = ['forge-git-stash-context-menu'];
export const SHELF_CONTEXT_MENU: MenuPath = ['forge-git-shelf-context-menu'];

/** URI scheme of read-only shelved file contents in diffs: `forge-shelf:/abs/path?{"projectId",…,"side"}`. */
export const SHELF_SCHEME = 'forge-shelf';

/** What the Stash / Shelf tabs have selected; the tab commands act on it (palette without selection → quick pick). */
export interface SelectedStash {
    readonly repo: string;
    readonly entry: GitStashEntry;
}

export interface SelectedShelf {
    readonly shelf: GitShelf;
    /** Files selected in the right-hand list (empty = none selected: the whole shelf). */
    readonly paths: readonly string[];
}

/** Selection of the two tabs and «the shelves changed» notifications (shared by the tabs and the commands). */
@injectable()
export class StashUiState {

    protected stashSelection: SelectedStash | undefined;
    protected shelfSelection: SelectedShelf | undefined;
    protected readonly onDidChangeShelvesEmitter = new Emitter<void>();
    /** Fired after shelve / unshelve / delete / rename: the Shelf tab reloads. */
    readonly onDidChangeShelves: Event<void> = this.onDidChangeShelvesEmitter.event;

    get stash(): SelectedStash | undefined {
        return this.stashSelection;
    }

    set stash(value: SelectedStash | undefined) {
        this.stashSelection = value;
    }

    get shelf(): SelectedShelf | undefined {
        return this.shelfSelection;
    }

    set shelf(value: SelectedShelf | undefined) {
        this.shelfSelection = value;
    }

    shelvesChanged(): void {
        this.onDidChangeShelvesEmitter.fire();
    }
}

/** What the lazily loaded `ui/stash-ui.js` chunk offers to the eager contribution. */
export interface StashUi {
    createStashView(): GitToolWindowTabView;
    createShelfView(): GitToolWindowTabView;
    /** «Stash Changes…» dialog. */
    stashChanges(): Promise<void>;
    /** «Unstash Changes…» dialog (preselects the stash selected in the Stash tab). */
    unstashChanges(): Promise<void>;
    /** Apply / Pop the selected stash (quick pick without a selection). */
    applyStash(pop: boolean): Promise<void>;
    dropStash(): Promise<void>;
    clearStashes(): Promise<void>;
    unstashAsBranch(): Promise<void>;
    /** «Shelve Changes…» dialog. */
    shelveChanges(): Promise<void>;
    /** «Unshelve…» dialog for the selected shelf (quick pick without a selection). */
    unshelve(): Promise<void>;
    deleteShelf(): Promise<void>;
    renameShelf(): Promise<void>;
}
