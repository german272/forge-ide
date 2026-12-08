import { interfaces } from '@theia/core/shared/inversify';
import { CommandService } from '@theia/core/lib/common/command';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { MessageService } from '@theia/core/lib/common/message-service';
import { PreferenceService } from '@theia/core/lib/common/preferences';
import { ProgressService } from '@theia/core/lib/common/progress-service';
import { QuickInputService } from '@theia/core/lib/common/quick-pick-service';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import {
    AUTO_FETCH_MINUTES_PREFERENCE, DEFAULT_AUTO_FETCH_MINUTES, DEFAULT_PULL_MODE, PULL_MODE_PREFERENCE
} from '../../../common/git-preferences.js';
import type { GitPullMode, GitRepository, GitServer } from '../../../common/git-protocol.js';
import { GitClientEvents, GitRepositories } from '../../git-frontend-api.js';

/** Theia services the lazily loaded branches UI uses, resolved once on first use. */
export class BranchesServices {

    readonly repositories: GitRepositories;
    readonly events: GitClientEvents;
    readonly messages: MessageService;
    readonly progress: ProgressService;
    readonly quickInput: QuickInputService;
    readonly commands: CommandService;
    readonly preferences: PreferenceService;
    readonly workspace: WorkspaceService;

    constructor(container: interfaces.Container) {
        this.repositories = container.get<GitRepositories>(GitRepositories);
        this.events = container.get<GitClientEvents>(GitClientEvents);
        this.messages = container.get(MessageService);
        this.progress = container.get(ProgressService);
        this.quickInput = container.get<QuickInputService>(QuickInputService);
        this.commands = container.get<CommandService>(CommandService);
        this.preferences = container.get<PreferenceService>(PreferenceService);
        this.workspace = container.get(WorkspaceService);
    }

    get server(): GitServer {
        return this.repositories.server;
    }

    /** Absolute path of the project root (the first workspace root). */
    get projectRoot(): string | undefined {
        const root = this.workspace.tryGetRoots()[0];
        if (!root) {
            return undefined;
        }
        const path = FileUri.fsPath(root.resource);
        return path.length > 1 && path.endsWith('/') ? path.substring(0, path.length - 1) : path;
    }

    get pullMode(): GitPullMode {
        const mode = this.preferences.get<string>(PULL_MODE_PREFERENCE, DEFAULT_PULL_MODE);
        return mode === 'rebase' ? 'rebase' : 'merge';
    }

    get autoFetchMinutes(): number {
        const value = this.preferences.get<number>(AUTO_FETCH_MINUTES_PREFERENCE, DEFAULT_AUTO_FETCH_MINUTES);
        return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : DEFAULT_AUTO_FETCH_MINUTES;
    }

    repository(root: string | undefined): GitRepository | undefined {
        const repositories = this.repositories.repositories;
        return root === undefined ? this.repositories.primary : repositories.find(repo => repo.root === root);
    }
}
