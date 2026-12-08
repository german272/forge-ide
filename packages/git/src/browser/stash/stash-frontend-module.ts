import { ContainerModule } from '@theia/core/shared/inversify';
import { CommandContribution } from '@theia/core/lib/common/command';
import { MenuContribution } from '@theia/core/lib/common/menu';
import { ResourceResolver } from '@theia/core/lib/common/resource';
import { GitToolWindowTab } from '../branches/branches-api.js';
import { StashContainer, StashUiState } from './stash-api.js';
import {
    ShelfResourceResolver, ShelfToolWindowTab, StashCommandContribution, StashToolWindowTab, StashUiLoader
} from './stash-contribution.js';

/**
 * Stage 6 «Stash / Shelf» (docs/stage6-design.md): the «Stash» and «Shelf» tabs of the Git tool window,
 * Stash Changes… / Unstash Changes… / Shelve Changes… dialogs and the tab actions. At startup only the
 * commands, the menus, the two tab registrations and the `forge-shelf:` resource resolver exist; the tabs,
 * dialogs and actions are a lazily loaded chunk (ui/stash-ui.ts, with its CSS).
 */
export default new ContainerModule(bind => {
    bind(StashContainer).toDynamicValue(ctx => ctx.container).inSingletonScope();
    bind(StashUiState).toSelf().inSingletonScope();
    bind(StashUiLoader).toSelf().inSingletonScope();

    bind(StashCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(StashCommandContribution);
    bind(MenuContribution).toService(StashCommandContribution);

    bind(StashToolWindowTab).toSelf().inSingletonScope();
    bind(GitToolWindowTab).toService(StashToolWindowTab);
    bind(ShelfToolWindowTab).toSelf().inSingletonScope();
    bind(GitToolWindowTab).toService(ShelfToolWindowTab);

    bind(ShelfResourceResolver).toSelf().inSingletonScope();
    bind(ResourceResolver).toService(ShelfResourceResolver);
});
