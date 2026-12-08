import { interfaces } from '@theia/core/shared/inversify';
import { ContextKeyService } from '@theia/core/lib/browser/context-key-service';
import { ContextMenuRenderer } from '@theia/core/lib/browser/context-menu-renderer';
import { LabelProvider } from '@theia/core/lib/browser/label-provider';
import { StorageService } from '@theia/core/lib/browser/storage-service';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { MenuModelRegistry } from '@theia/core/lib/common/menu';
import { MessageService } from '@theia/core/lib/common/message-service';
import { PreferenceService } from '@theia/core/lib/common/preferences/preference-service';
import { QuickInputService } from '@theia/core/lib/common/quick-pick-service';
import { EditorManager } from '@theia/editor/lib/browser/editor-manager';
import { GitRepositoriesImpl } from '../core/git-repositories.js';
import { GitOperationBanner } from '../git-frontend-api.js';
import { ChangelistService } from './changelist-service.js';
import { CommitSelectionImpl } from './commit-selection.js';

/** Theia services the lazily loaded Commit window uses, resolved once on first open. */
export interface CommitServices {
    readonly repositories: GitRepositoriesImpl;
    readonly changelists: ChangelistService;
    readonly selection: CommitSelectionImpl;
    readonly commands: CommandRegistry;
    readonly menus: MenuModelRegistry;
    readonly contextMenu: ContextMenuRenderer;
    readonly contextKeys: ContextKeyService;
    readonly messages: MessageService;
    readonly labels: LabelProvider;
    readonly editors: EditorManager;
    readonly preferences: PreferenceService;
    readonly storage: StorageService;
    readonly quickInput: QuickInputService;
    /** The operation in progress (rewrite module); undefined when that module is not installed. */
    readonly operationBanner: GitOperationBanner | undefined;
}

export function resolveCommitServices(container: interfaces.Container): CommitServices {
    return {
        repositories: container.get(GitRepositoriesImpl),
        changelists: container.get(ChangelistService),
        selection: container.get(CommitSelectionImpl),
        commands: container.get(CommandRegistry),
        menus: container.get(MenuModelRegistry),
        contextMenu: container.get(ContextMenuRenderer),
        contextKeys: container.get<ContextKeyService>(ContextKeyService),
        messages: container.get(MessageService),
        labels: container.get(LabelProvider),
        editors: container.get(EditorManager),
        preferences: container.get<PreferenceService>(PreferenceService),
        storage: container.get<StorageService>(StorageService),
        quickInput: container.get<QuickInputService>(QuickInputService),
        operationBanner: container.isBound(GitOperationBanner) ? container.get<GitOperationBanner>(GitOperationBanner) : undefined
    };
}
