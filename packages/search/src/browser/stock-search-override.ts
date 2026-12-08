import { injectable } from '@theia/core/shared/inversify';
import { FrontendApplication } from '@theia/core/lib/browser/frontend-application';
import { KeybindingRegistry } from '@theia/core/lib/browser/keybinding';
import { CommandRegistry } from '@theia/core/lib/common/command';
import URI from '@theia/core/lib/common/uri';
import { SearchInWorkspaceCommands, SearchInWorkspaceFrontendContribution } from '@theia/search-in-workspace/lib/browser/search-in-workspace-frontend-contribution';
import { SearchInWorkspaceWidget } from '@theia/search-in-workspace/lib/browser/search-in-workspace-widget';
import { SEARCH_VIEW_CONTAINER_ID } from '@theia/search-in-workspace/lib/browser/search-in-workspace-factory';
import { ForgeFindCommands } from './search-commands.js';

/**
 * Replaces Theia's Search view with the Forge popup and Find window (spec: "Стандартный виджет
 * Search заменяется … через DI"). Rebound in place of SearchInWorkspaceFrontendContribution, so:
 * - the view is never opened on a fresh layout and is closed if an old layout restores it,
 *   so it gets no stripe button;
 * - its keybindings are gone (the keymap package binds Ctrl/Cmd+Shift+F/R to our commands);
 * - its commands (Edit → Find in Files, Replace in Files, Find in Folder…, View → Search, and the
 *   keymap's fallback ids) open the Forge popup instead.
 * The rest of @theia/search-in-workspace stays: the ripgrep backend and `search.*` preferences.
 */
@injectable()
export class ForgeStockSearchContribution extends SearchInWorkspaceFrontendContribution {

    override async initializeLayout(_app: FrontendApplication): Promise<void> {
        // The stock view is not part of the Forge layout.
    }

    override registerCommands(commands: CommandRegistry): Promise<void> {
        // The stock implementation registers everything synchronously before its first await.
        const done = super.registerCommands(commands);
        this.redirect(commands, SearchInWorkspaceCommands.OPEN_SIW_WIDGET.id, ForgeFindCommands.FIND_IN_FILES);
        this.redirect(commands, SearchInWorkspaceCommands.TOGGLE_SIW_WIDGET.id, ForgeFindCommands.FIND_IN_FILES);
        this.redirect(commands, SearchInWorkspaceCommands.REPLACE_IN_FILES.id, ForgeFindCommands.REPLACE_IN_FILES);
        this.redirect(commands, SearchInWorkspaceCommands.FOCUS_NEXT_RESULT.id, ForgeFindCommands.NEXT_OCCURRENCE);
        this.redirect(commands, SearchInWorkspaceCommands.FOCUS_PREV_RESULT.id, ForgeFindCommands.PREVIOUS_OCCURRENCE);
        const folder = commands.getCommand(SearchInWorkspaceCommands.FIND_IN_FOLDER.id) ?? SearchInWorkspaceCommands.FIND_IN_FOLDER;
        commands.unregisterCommand(folder.id);
        commands.registerCommand(folder, this.newUriAwareCommandHandler({
            execute: (uri: URI) => commands.executeCommand(ForgeFindCommands.FIND_IN_DIRECTORY, uri)
        }));
        return done;
    }

    protected redirect(commands: CommandRegistry, stockId: string, forgeId: string): void {
        const command = commands.getCommand(stockId) ?? { id: stockId };
        commands.unregisterCommand(stockId);
        commands.registerCommand(command, {
            execute: (...args: unknown[]) => commands.executeCommand(forgeId, ...args),
            isEnabled: () => commands.isEnabled(forgeId)
        });
    }

    override registerKeybindings(_keybindings: KeybindingRegistry): void {
        // Ctrl/Cmd+Shift+F, Ctrl/Cmd+Shift+R and Ctrl+Alt+↓/↑ belong to the Forge commands (keymap package).
    }

    onDidInitializeLayout(_app: FrontendApplication): void {
        // A layout saved before Forge replaced the view may still contain it.
        for (const id of [SEARCH_VIEW_CONTAINER_ID, SearchInWorkspaceWidget.ID]) {
            if (this.shell.getWidgetById(id)) {
                void this.shell.closeWidget(id);
            }
        }
    }
}
