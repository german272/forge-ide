import { inject, injectable, interfaces } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { MenuContribution, MenuModelRegistry } from '@theia/core/lib/common/menu';
import { Resource, ResourceResolver } from '@theia/core/lib/common/resource';
import URI from '@theia/core/lib/common/uri';
import { ForgeGitCommands, ToolWindowId } from '@forge/core';
import { ToolWindowManager } from '@forge/layout/lib/browser/tool-window-manager';
import type { GitShelvedFileContent } from '../../common/git-advanced-protocol.js';
import { GitRepositories, GitToolWindowTabs } from '../git-frontend-api.js';
import { GitToolWindowApi, GitToolWindowTab, GitToolWindowTabView } from '../branches/branches-api.js';
import { COMMIT_VIEW_CONTEXT_MENU } from '../commit/commit-view-api.js';
import { decodeShelfQuery } from './shelf-query.js';
import { SHELF_CONTEXT_MENU, SHELF_SCHEME, STASH_CONTEXT_MENU, StashContainer, StashTabCommands, StashUi } from './stash-api.js';

const CATEGORY = 'Git';

function hasSelectTab(widget: unknown): widget is GitToolWindowApi {
    return typeof widget === 'object' && widget !== null && typeof (widget as Partial<GitToolWindowApi>).selectTab === 'function';
}

/** Loads the Stash / Shelf UI chunk (tabs, dialogs, actions) on first use. */
@injectable()
export class StashUiLoader {

    @inject(StashContainer) protected readonly container!: interfaces.Container;

    protected loading: Promise<StashUi> | undefined;

    load(): Promise<StashUi> {
        if (!this.loading) {
            const loading = import('./ui/stash-ui.js').then(module => module.createStashUi(this.container));
            loading.catch(error => {
                console.error('Forge: could not load the stash UI', error);
                this.loading = undefined;
            });
            this.loading = loading;
        }
        return this.loading;
    }
}

/** «Stash» tab of the Git tool window. */
@injectable()
export class StashToolWindowTab implements GitToolWindowTab {
    readonly id = GitToolWindowTabs.STASH;
    readonly label = 'Stash';
    readonly order = 30;

    @inject(StashUiLoader) protected readonly loader!: StashUiLoader;

    async create(): Promise<GitToolWindowTabView> {
        return (await this.loader.load()).createStashView();
    }
}

/** «Shelf» tab of the Git tool window. */
@injectable()
export class ShelfToolWindowTab implements GitToolWindowTab {
    readonly id = GitToolWindowTabs.SHELF;
    readonly label = 'Shelf';
    readonly order = 40;

    @inject(StashUiLoader) protected readonly loader!: StashUiLoader;

    async create(): Promise<GitToolWindowTabView> {
        return (await this.loader.load()).createShelfView();
    }
}

/**
 * Commands of the stash module: Stash Changes…, Unstash Changes…, Show Stashes, Shelve Changes…, Show Shelf
 * (ForgeGitCommands) and the tab actions (StashTabCommands: Apply / Pop / Drop / Clear / Unstash as
 * Branch…, Unshelve… / Delete / Rename), all in the palette; the tab actions also in the tabs' context menus.
 */
@injectable()
export class StashCommandContribution implements CommandContribution, MenuContribution {

    @inject(GitRepositories) protected readonly repositories!: GitRepositories;
    @inject(StashUiLoader) protected readonly loader!: StashUiLoader;
    @inject(ToolWindowManager) protected readonly toolWindows!: ToolWindowManager;

    registerCommands(registry: CommandRegistry): void {
        const hasRepo = () => this.repositories.repositories.length > 0;
        const register = (id: string, label: string, run: (ui: StashUi) => Promise<void>, enabled: () => boolean = hasRepo) =>
            registry.registerCommand(Command.toDefaultLocalizedCommand({ id, category: CATEGORY, label }), {
                execute: async () => run(await this.loader.load()),
                isEnabled: enabled
            });
        register(ForgeGitCommands.STASH, 'Stash Changes…', ui => ui.stashChanges());
        register(ForgeGitCommands.UNSTASH, 'Unstash Changes…', ui => ui.unstashChanges());
        register(ForgeGitCommands.SHELVE, 'Shelve Changes…', ui => ui.shelveChanges());
        registry.registerCommand(Command.toDefaultLocalizedCommand({ id: ForgeGitCommands.SHOW_STASHES, category: CATEGORY, label: 'Show Stashes' }), {
            execute: () => this.showTab(GitToolWindowTabs.STASH)
        });
        registry.registerCommand(Command.toDefaultLocalizedCommand({ id: ForgeGitCommands.SHOW_SHELF, category: CATEGORY, label: 'Show Shelf' }), {
            execute: () => this.showTab(GitToolWindowTabs.SHELF)
        });

        register(StashTabCommands.APPLY, 'Apply Stash', ui => ui.applyStash(false));
        register(StashTabCommands.POP, 'Pop Stash', ui => ui.applyStash(true));
        register(StashTabCommands.DROP, 'Drop Stash', ui => ui.dropStash());
        register(StashTabCommands.CLEAR, 'Clear Stashes', ui => ui.clearStashes());
        register(StashTabCommands.UNSTASH_AS_BRANCH, 'Unstash as Branch…', ui => ui.unstashAsBranch());
        register(StashTabCommands.UNSHELVE, 'Unshelve…', ui => ui.unshelve(), () => true);
        register(StashTabCommands.DELETE_SHELF, 'Delete Shelved Changes', ui => ui.deleteShelf(), () => true);
        register(StashTabCommands.RENAME_SHELF, 'Rename Shelved Changes…', ui => ui.renameShelf(), () => true);
    }

    registerMenus(menus: MenuModelRegistry): void {
        const item = (path: readonly string[], commandId: string, order: string) => menus.registerMenuAction([...path], { commandId, order });
        item([...STASH_CONTEXT_MENU, '1_unstash'], StashTabCommands.APPLY, '1');
        item([...STASH_CONTEXT_MENU, '1_unstash'], StashTabCommands.POP, '2');
        item([...STASH_CONTEXT_MENU, '1_unstash'], StashTabCommands.UNSTASH_AS_BRANCH, '3');
        item([...STASH_CONTEXT_MENU, '2_remove'], StashTabCommands.DROP, '1');
        item([...STASH_CONTEXT_MENU, '2_remove'], StashTabCommands.CLEAR, '2');
        item([...SHELF_CONTEXT_MENU, '1_unshelve'], StashTabCommands.UNSHELVE, '1');
        item([...SHELF_CONTEXT_MENU, '2_edit'], StashTabCommands.RENAME_SHELF, '1');
        item([...SHELF_CONTEXT_MENU, '2_edit'], StashTabCommands.DELETE_SHELF, '2');
        // «Shelve Changes…» in the Commit tool window's context menu (WebStorm: right after Rollback).
        item([...COMMIT_VIEW_CONTEXT_MENU, '2_vcs'], ForgeGitCommands.SHELVE, '3');
    }

    protected async showTab(id: string): Promise<void> {
        const widget = await this.toolWindows.show(ToolWindowId.GIT_LOG, true);
        if (hasSelectTab(widget)) {
            await widget.selectTab(id);
        }
    }
}

/** A read-only side of a shelved file's diff (GitServer.getShelvedFile). */
class ShelfResource implements Resource {

    readonly readOnly = true;

    constructor(readonly uri: URI, protected readonly load: () => Promise<string>) { }

    readContents(): Promise<string> {
        return this.load();
    }

    dispose(): void {
        // Nothing to release: the content is fetched on demand.
    }
}

const SHELF_CONTENT_CACHE_MS = 5_000;

/** Resolves `forge-shelf:` URIs; both sides of one diff share one backend call. */
@injectable()
export class ShelfResourceResolver implements ResourceResolver {

    @inject(GitRepositories) protected readonly repositories!: GitRepositories;

    protected readonly cache = new Map<string, { readonly at: number; readonly content: Promise<GitShelvedFileContent> }>();

    resolve(uri: URI): Resource {
        if (uri.scheme !== SHELF_SCHEME) {
            throw new Error(`Not a shelf URI: ${uri.toString()}`);
        }
        const query = decodeShelfQuery(uri.query);
        if (!query) {
            throw new Error(`Not a shelf URI: ${uri.toString()}`);
        }
        return new ShelfResource(uri, async () => {
            const content = await this.load(query.projectId, query.shelfId, query.path);
            return (query.side === 'before' ? content.before : content.after) ?? '';
        });
    }

    /** Both sides of a shelved file (cached for a few seconds: the diff editor reads both sides at once). */
    load(projectId: string, shelfId: string, path: string): Promise<GitShelvedFileContent> {
        const key = JSON.stringify([projectId, shelfId, path]);
        const now = Date.now();
        for (const [cachedKey, cached] of this.cache) {
            if (now - cached.at > SHELF_CONTENT_CACHE_MS) {
                this.cache.delete(cachedKey);
            }
        }
        const cached = this.cache.get(key);
        if (cached) {
            return cached.content;
        }
        const content = this.repositories.server.getShelvedFile(projectId, shelfId, path);
        content.catch(() => this.cache.delete(key));
        this.cache.set(key, { at: now, content });
        return content;
    }
}

