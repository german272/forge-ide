import { inject, injectable, interfaces } from '@theia/core/shared/inversify';
import { CommonMenus } from '@theia/core/lib/browser/common-menus';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { MenuContribution, MenuModelRegistry } from '@theia/core/lib/common/menu';
import { MessageService } from '@theia/core/lib/common/message-service';
import { PreferenceService } from '@theia/core/lib/common/preferences';
import { FileDialogService } from '@theia/filesystem/lib/browser/file-dialog/file-dialog-service';
import { WorkspaceCommands } from '@theia/workspace/lib/browser/workspace-commands';
import { ForgeProjectCommands } from '@forge/core';
import type { CloneFlowServices } from './clone/clone-flow.js';
import { CloneClientImpl } from './clone-client.js';
import { projectsSettings } from './project-paths.js';
import { HIBERNATE_AFTER_PREFERENCE, WARM_LIMIT_PREFERENCE } from './project-preferences.js';
import { epochNow, ProjectService } from './project-service.js';
import { ForgeProjectTabsProvider } from './project-tabs-provider.js';
import { ProjectTerminals } from './project-terminal.js';
import type { PopupAnchor, RecentProjectsPopupServices } from './recent-projects/recent-projects-popup.js';

/** The DI container, for the lazily loaded popup and clone flow to resolve services from. */
export const ProjectsContainer = Symbol('ProjectsContainer');

const CATEGORY = 'Project';

function isAnchor(arg: unknown): arg is PopupAnchor {
    const candidate = arg as Partial<PopupAnchor> | undefined;
    return typeof candidate?.x === 'number' && typeof candidate.y === 'number';
}

/**
 * `forge.projects.*` commands (keys are bound in @forge/keymap), File menu entries, the projects
 * preferences → main, and Theia's "Close Folder" → close this project tab.
 */
@injectable()
export class ProjectCommandContribution implements CommandContribution, MenuContribution, FrontendApplicationContribution {

    @inject(ProjectsContainer) protected readonly container!: interfaces.Container;
    @inject(ProjectService) protected readonly projects!: ProjectService;
    @inject(ForgeProjectTabsProvider) protected readonly tabs!: ForgeProjectTabsProvider;
    @inject(CommandRegistry) protected readonly commandRegistry!: CommandRegistry;
    @inject(PreferenceService) protected readonly preferences!: PreferenceService;
    @inject(FileDialogService) protected readonly fileDialog!: FileDialogService;
    @inject(MessageService) protected readonly messages!: MessageService;

    protected popup: Promise<typeof import('./recent-projects/recent-projects-popup.js')> | undefined;
    protected cloneFlow: Promise<typeof import('./clone/clone-flow.js')> | undefined;

    registerCommands(commands: CommandRegistry): void {
        const command = (id: string, label?: string): Command => label ? { id, label, category: CATEGORY } : { id };
        commands.registerCommand(command(ForgeProjectCommands.NEXT, 'Next Project'), {
            execute: () => this.run(this.projects.cycle(1, epochNow()))
        });
        commands.registerCommand(command(ForgeProjectCommands.PREVIOUS, 'Previous Project'), {
            execute: () => this.run(this.projects.cycle(-1, epochNow()))
        });
        commands.registerCommand(command(ForgeProjectCommands.SWITCH_TO), {
            execute: (index?: unknown) => {
                if (typeof index === 'number' && index >= 1) {
                    return this.run(this.projects.switchTo(Math.floor(index), epochNow()));
                }
            }
        });
        commands.registerCommand(command(ForgeProjectCommands.OPEN_RECENT, 'Recent Projects…'), {
            execute: (anchor?: unknown) => this.openRecent(isAnchor(anchor) ? anchor : undefined)
        });
        commands.registerCommand(command(ForgeProjectCommands.OPEN_FOLDER, 'Open Folder in a Tab…'), {
            execute: () => this.openFolder()
        });
        commands.registerCommand(command(ForgeProjectCommands.CLONE, 'Clone Repository…'), {
            execute: () => this.cloneRepository()
        });
        commands.registerCommand(command(ForgeProjectCommands.CLOSE, 'Close Project'), {
            execute: (id?: unknown) => this.tabs.closeProject(typeof id === 'string' ? id : this.projects.projectId)
        });
        commands.registerCommand(command(ForgeProjectCommands.HIBERNATE), {
            execute: (id?: unknown) => {
                if (typeof id === 'string') {
                    return this.run(this.projects.hibernate(id));
                }
            }
        });
    }

    registerMenus(menus: MenuModelRegistry): void {
        menus.registerMenuAction(CommonMenus.FILE_OPEN, { commandId: ForgeProjectCommands.OPEN_RECENT, label: 'Recent Projects…', order: '0_forge_1' });
        menus.registerMenuAction(CommonMenus.FILE_OPEN, { commandId: ForgeProjectCommands.CLONE, label: 'Clone Repository…', order: '0_forge_2' });
        menus.registerMenuAction(CommonMenus.FILE_CLOSE, { commandId: ForgeProjectCommands.CLOSE, label: 'Close Project', order: '0_forge' });
    }

    onStart(): void {
        // After every contribution registered its commands: our handler goes first.
        this.commandRegistry.registerHandler(WorkspaceCommands.CLOSE.id, {
            execute: () => this.tabs.closeProject(this.projects.projectId),
            isEnabled: () => true
        });

        // Projects preferences → main, from the active view: at start, on change, on becoming active.
        // `activated`: onDidActivate may arrive before the snapshot that names this view active.
        const sendSettings = (activated = false) => {
            if (activated || this.projects.isActive) {
                const settings = projectsSettings(this.preferences.get(WARM_LIMIT_PREFERENCE), this.preferences.get(HIBERNATE_AFTER_PREFERENCE));
                this.run(this.projects.configure(settings));
            }
        };
        Promise.all([this.preferences.ready, this.projects.hello()]).then(() => sendSettings(), () => { /* reported by ProjectService */ });
        this.preferences.onPreferenceChanged(event => {
            if (event.preferenceName === WARM_LIMIT_PREFERENCE || event.preferenceName === HIBERNATE_AFTER_PREFERENCE) {
                sendSettings();
            }
        });
        this.projects.onDidActivate(() => sendSettings(true));
    }

    protected async openRecent(anchor: PopupAnchor | undefined): Promise<void> {
        // The popup is not needed at startup: its code and CSS load on first use.
        this.popup ??= import('./recent-projects/recent-projects-popup.js');
        this.popup.catch(() => this.popup = undefined);
        const module = await this.popup;
        const services: RecentProjectsPopupServices = {
            projects: this.projects,
            container: this.container,
            openFolder: () => this.openFolder(),
            cloneRepository: () => this.cloneRepository()
        };
        module.toggleRecentProjectsPopup(services, anchor);
    }

    protected async openFolder(): Promise<void> {
        const uri = await this.fileDialog.showOpenDialog({
            title: 'Open Folder',
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
            openLabel: 'Open'
        });
        if (!uri) {
            return;
        }
        const path = uri.path.fsPath();
        const id = await this.projects.open(path, { startedAt: epochNow() });
        if (!id) {
            this.messages.warn(`Not a folder: ${path}`);
        }
    }

    protected async cloneRepository(): Promise<void> {
        this.cloneFlow ??= import('./clone/clone-flow.js');
        this.cloneFlow.catch(() => this.cloneFlow = undefined);
        const module = await this.cloneFlow;
        const services: CloneFlowServices = {
            container: this.container,
            projects: this.projects,
            cloneClient: this.container.get(CloneClientImpl),
            terminals: this.container.get(ProjectTerminals)
        };
        await module.runCloneFlow(services);
    }

    protected run(action: Promise<unknown>): Promise<void> {
        return action.then(() => undefined, error => console.error('Forge: project command failed', error));
    }
}
