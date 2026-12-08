import { interfaces } from '@theia/core/shared/inversify';
import { ClipboardService } from '@theia/core/lib/browser/clipboard-service';
import { ContextMenuRenderer } from '@theia/core/lib/browser/context-menu-renderer';
import { CommandService } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import { ProgressService } from '@theia/core/lib/common/progress-service';
import { QuickInputService } from '@theia/core/lib/common/quick-pick-service';
import type { GitRepository, GitServer } from '../../../common/git-protocol.js';
import { GitLogSelection, GitRepositories } from '../../git-frontend-api.js';

/** Theia services the lazily loaded Log UI uses, resolved once on first use. */
export class LogServices {

    readonly repositories: GitRepositories;
    readonly selection: GitLogSelection;
    readonly messages: MessageService;
    readonly progress: ProgressService;
    readonly quickInput: QuickInputService;
    readonly commands: CommandService;
    readonly contextMenu: ContextMenuRenderer;
    readonly clipboard: ClipboardService;

    constructor(container: interfaces.Container) {
        this.repositories = container.get<GitRepositories>(GitRepositories);
        this.selection = container.get<GitLogSelection>(GitLogSelection);
        this.messages = container.get(MessageService);
        this.progress = container.get(ProgressService);
        this.quickInput = container.get<QuickInputService>(QuickInputService);
        this.commands = container.get<CommandService>(CommandService);
        this.contextMenu = container.get(ContextMenuRenderer);
        this.clipboard = container.get<ClipboardService>(ClipboardService);
    }

    get server(): GitServer {
        return this.repositories.server;
    }

    repository(root: string | undefined): GitRepository | undefined {
        return root === undefined ? this.repositories.primary : this.repositories.repositories.find(repo => repo.root === root);
    }
}

let shared: LogServices | undefined;

/** One instance per frontend (the view and the actions share it). */
export function logServices(container: interfaces.Container): LogServices {
    if (!shared) {
        shared = new LogServices(container);
    }
    return shared;
}
