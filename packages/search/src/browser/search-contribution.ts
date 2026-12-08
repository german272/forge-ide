import { inject, injectable, interfaces } from '@theia/core/shared/inversify';
import { CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import URI from '@theia/core/lib/common/uri';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import type { FindPopupMode, FindUi } from './find-ui-api.js';
import {
    FIND_IN_DIRECTORY_COMMAND, FIND_IN_FILES_COMMAND, NEXT_OCCURRENCE_COMMAND, PREVIOUS_OCCURRENCE_COMMAND, REPLACE_IN_FILES_COMMAND
} from './search-commands.js';

/** The DI container, for the lazily loaded UI module to resolve its services from. */
export const SearchContainer = Symbol('SearchContainer');

/**
 * Everything of the search package that exists at startup: four commands. The popup, the Find
 * window, the backend proxy and Monaco preview code load with a dynamic import on first use.
 */
@injectable()
export class SearchContribution implements CommandContribution {

    @inject(SearchContainer) protected readonly container!: interfaces.Container;
    @inject(WorkspaceService) protected readonly workspaceService!: WorkspaceService;

    protected ui: Promise<FindUi> | undefined;
    protected loadedUi: FindUi | undefined;

    registerCommands(commands: CommandRegistry): void {
        const hasRoots = () => this.workspaceService.tryGetRoots().length > 0;
        commands.registerCommand(FIND_IN_FILES_COMMAND, { execute: () => this.open('find'), isEnabled: hasRoots });
        commands.registerCommand(REPLACE_IN_FILES_COMMAND, { execute: () => this.open('replace'), isEnabled: hasRoots });
        commands.registerCommand(FIND_IN_DIRECTORY_COMMAND, {
            execute: (uri?: unknown) => this.open('find', uri instanceof URI ? uri : undefined),
            isEnabled: hasRoots
        });
        commands.registerCommand(NEXT_OCCURRENCE_COMMAND, {
            execute: () => this.loadedUi?.stepOccurrence(1),
            isEnabled: () => !!this.loadedUi?.hasOccurrences()
        });
        commands.registerCommand(PREVIOUS_OCCURRENCE_COMMAND, {
            execute: () => this.loadedUi?.stepOccurrence(-1),
            isEnabled: () => !!this.loadedUi?.hasOccurrences()
        });
    }

    protected async open(mode: FindPopupMode, directory?: URI): Promise<void> {
        const startedAt = performance.now();
        const ui = await this.loadUi();
        await ui.openPopup({ mode, startedAt, directory });
    }

    protected loadUi(): Promise<FindUi> {
        if (this.ui) {
            return this.ui;
        }
        const loading = import('./ui/find-ui.js').then(module => {
            const ui = module.createFindUi(this.container);
            this.loadedUi = ui;
            return ui;
        });
        loading.catch(error => {
            console.error('Forge: could not load the Find in Files UI', error);
            this.ui = undefined;
        });
        this.ui = loading;
        return loading;
    }
}
