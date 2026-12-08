import { interfaces } from '@theia/core/shared/inversify';
import { ContextMenuRenderer } from '@theia/core/lib/browser/context-menu-renderer';
import { OpenerService } from '@theia/core/lib/browser/opener-service';
import { CommandService } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import { QuickInputService } from '@theia/core/lib/common/quick-pick-service';
import type { GitServer } from '../../../common/git-protocol.js';
import { ChangelistService } from '../../commit/changelist-service.js';
import { fallbackProjectId } from '../../core/git-paths.js';
import { GitProjectIdProvider } from '../../core/git-project-id.js';
import { GitRepositoriesImpl } from '../../core/git-repositories.js';
import { StashUiState } from '../stash-api.js';

/** Theia services the lazily loaded Stash / Shelf UI uses, resolved once on first use. */
export class StashServices {

    readonly repositories: GitRepositoriesImpl;
    readonly changelists: ChangelistService;
    readonly state: StashUiState;
    readonly messages: MessageService;
    readonly quickInput: QuickInputService;
    readonly commands: CommandService;
    readonly contextMenu: ContextMenuRenderer;
    readonly opener: OpenerService;
    protected readonly projectIdProvider: GitProjectIdProvider | undefined;

    constructor(container: interfaces.Container) {
        this.repositories = container.get(GitRepositoriesImpl);
        this.changelists = container.get(ChangelistService);
        this.state = container.get(StashUiState);
        this.messages = container.get(MessageService);
        this.quickInput = container.get<QuickInputService>(QuickInputService);
        this.commands = container.get<CommandService>(CommandService);
        this.contextMenu = container.get(ContextMenuRenderer);
        this.opener = container.get<OpenerService>(OpenerService);
        this.projectIdProvider = container.isBound(GitProjectIdProvider) ? container.get<GitProjectIdProvider>(GitProjectIdProvider) : undefined;
    }

    get server(): GitServer {
        return this.repositories.server;
    }

    /** The id shelves are stored under (same as the changelists'). */
    get projectId(): string | undefined {
        const provided = this.projectIdProvider?.projectId();
        if (provided) {
            return provided;
        }
        const root = this.repositories.projectRoot;
        return root ? fallbackProjectId(root) : undefined;
    }

    /** Repository name for labels ("" when the project has a single repository). */
    repoLabel(root: string): string {
        const repositories = this.repositories.repositories;
        return repositories.length > 1 ? repositories.find(repo => repo.root === root)?.name ?? root : '';
    }
}
