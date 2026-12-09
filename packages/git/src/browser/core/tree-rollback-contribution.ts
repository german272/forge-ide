import { inject, injectable } from '@theia/core/shared/inversify';
import { CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { MenuContribution, MenuModelRegistry } from '@theia/core/lib/common/menu';
import { MessageService } from '@theia/core/lib/common/message-service';
import { SelectionService } from '@theia/core/lib/common/selection-service';
import { UriSelection } from '@theia/core/lib/common/selection';
import URI from '@theia/core/lib/common/uri';
import { EditorManager } from '@theia/editor/lib/browser/editor-manager';
import { ProjectTreeMenus } from '@forge/tree/lib/browser/project-tree-contribution';
import { GitRepositoriesImpl } from './git-repositories.js';
import { TreeRollbackPlan, treeRollbackPlan } from './tree-rollback.js';

export const ROLLBACK_TREE_SELECTION_COMMAND = 'forge.git.rollbackTreeSelection';

/**
 * Project tree context menu → Git → Rollback…: rolls back the changed files among the selected files and
 * inside the selected folders, after the same confirmation as in the Commit tool window. The dialog code
 * loads on first use.
 */
@injectable()
export class TreeRollbackContribution implements CommandContribution, MenuContribution {

    @inject(SelectionService) protected readonly selectionService!: SelectionService;
    @inject(GitRepositoriesImpl) protected readonly repositories!: GitRepositoriesImpl;
    @inject(EditorManager) protected readonly editorManager!: EditorManager;
    @inject(MessageService) protected readonly messages!: MessageService;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand({ id: ROLLBACK_TREE_SELECTION_COMMAND, label: 'Rollback Selected Files…', category: 'Git' }, {
            execute: () => this.rollback().catch(error => this.messages.error(`Rollback failed: ${String(error)}`)),
            isEnabled: () => this.plan().files.length > 0,
            isVisible: () => this.plan().files.length > 0
        });
    }

    registerMenus(menus: MenuModelRegistry): void {
        menus.registerSubmenu(ProjectTreeMenus.GIT_SUBMENU, 'Git');
        menus.registerMenuAction(ProjectTreeMenus.GIT_SUBMENU, { commandId: ROLLBACK_TREE_SELECTION_COMMAND, label: 'Rollback…', order: '1' });
    }

    protected plan(): TreeRollbackPlan {
        const selected = UriSelection.getUris(this.selectionService.selection)
            .filter(uri => uri.scheme === 'file')
            .map(uri => uri.path.fsPath());
        const repos = this.repositories.repositories.map(repository => ({
            root: repository.root,
            changes: this.repositories.getStatus(repository.root)?.changes ?? []
        }));
        return treeRollbackPlan(selected, repos);
    }

    protected async rollback(): Promise<void> {
        const plan = this.plan();
        if (plan.files.length === 0) {
            return;
        }
        const { confirmRollback } = await import('../commit/commit-dialogs.js');
        const root = this.repositories.projectRoot;
        const display = plan.files.map(file => root && file.startsWith(`${root}/`) ? file.substring(root.length + 1) : file);
        const choice = await confirmRollback(display, plan.addedCount);
        if (!choice) {
            return;
        }
        for (const group of plan.groups) {
            const result = await this.repositories.server.rollback(group.repo, group.paths, { deleteAdded: choice.deleteAdded });
            if (!result.ok) {
                this.messages.error(`Rollback failed: ${result.error || result.output}`);
                break;
            }
        }
        // Unsaved edits would win over the restored files on the next save: reload them from disk.
        const files = new Set(plan.files);
        for (const widget of this.editorManager.all) {
            const uri = widget.editor.uri;
            if (uri.scheme === 'file' && files.has(uri.path.fsPath()) && widget.saveable.dirty && widget.saveable.revert) {
                await widget.saveable.revert();
            }
        }
        await this.repositories.refreshFiles(plan.files.map(file => URI.fromFilePath(file)));
    }
}
