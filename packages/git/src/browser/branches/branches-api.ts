import type { Disposable } from '@theia/core/lib/common/disposable';
import type { GitPushDialogArgs } from '../git-frontend-api.js';

/**
 * Symbols and small interfaces of branches-frontend-module. Everything here is tiny and loaded at
 * startup; the popup, dialogs and the Git tool window are lazily loaded chunks (`ui/`).
 */

/** The DI container, for the lazily loaded UI to resolve its services from. */
export const BranchesContainer = Symbol('BranchesContainer');

export const GIT_BRANCH_STATUS_ID = 'forge-git-branch';
/** Right side, after Ln/Col, encoding, EOL and language (see layout's status-bar-order.ts). */
export const GIT_BRANCH_STATUS_PRIORITY = 50_000;
/** Shell widget id of the Git tool window (ToolWindowId.GIT_LOG). */
export const GIT_TOOL_WINDOW_WIDGET_ID = 'forge-git-tool-window';
export const GIT_CONSOLE_TAB_ID = 'console';

export interface OpenPopupOptions {
    /** Anchor the popup under (or above) this element; centered at the top of the window otherwise. */
    readonly anchor?: HTMLElement;
    /** Repository root; default the primary one. */
    readonly repo?: string;
}

/** What the lazily loaded `ui/branches-ui.js` chunk offers to the eager contribution. */
export interface BranchesUi {
    readonly isPopupOpen: boolean;
    /** Opens the branches popup, or closes it when it is open. */
    togglePopup(options: OpenPopupOptions): void;
    openPushDialog(args?: GitPushDialogArgs): Promise<void>;
    /** Pull every repository of the project with the preferred mode. */
    updateProject(): Promise<void>;
    /** git fetch --all --prune in every repository of the project. */
    fetchAll(): Promise<void>;
}

/**
 * A tab of the Git tool window (bottom, Alt+9). Stage 5 contributes «Console»; stage 6 adds «Log»
 * by binding another GitToolWindowTab. Tabs are sorted by `order`; content is created on first show.
 */
export const GitToolWindowTab = Symbol('GitToolWindowTab');
export interface GitToolWindowTab {
    readonly id: string;
    readonly label: string;
    readonly order: number;
    /** Builds the tab content (load its code with a dynamic import here). */
    create(): Promise<GitToolWindowTabView>;
}

export interface GitToolWindowTabView extends Disposable {
    readonly node: HTMLElement;
    /** The tab became visible (also after the tool window was shown again). */
    onShow?(): void;
    onResize?(): void;
    focus?(): void;
}

/** What the Git tool window widget offers (ForgeGitCommands.SHOW_CONSOLE selects a tab). */
export interface GitToolWindowApi {
    selectTab(id: string): Promise<void>;
}
