import '../../../src/browser/style/commit.css';
import { interfaces } from '@theia/core/shared/inversify';
import { MonacoWorkspace } from '@theia/monaco/lib/browser/monaco-workspace';
import { CommitActions } from './commit-actions.js';
import { resolveCommitServices } from './commit-services.js';
import { UNVERSIONED_LIST_ID } from './commit-tree.js';
import { COMMIT_VIEW_CONTEXT_MENU, CommitUi, CommitView, CommitViewCommands } from './commit-view-api.js';
import { CommitWidget } from './commit-widget.js';

/** Entry of the lazily loaded Commit window chunk: the widget, its commands and context menu. */
class CommitUiImpl implements CommitUi {

    protected widget: CommitWidget | undefined;
    protected readonly actions: CommitActions;

    constructor(protected readonly container: interfaces.Container) {
        const services = resolveCommitServices(container);
        this.actions = new CommitActions(services);
        this.registerCommands();
    }

    getOrCreateView(): CommitView {
        if (!this.widget || this.widget.isDisposed) {
            this.widget = new CommitWidget(resolveCommitServices(this.container), this.actions, this.container.get(MonacoWorkspace));
        }
        return this.widget;
    }

    protected view(): CommitWidget | undefined {
        return this.widget && !this.widget.isDisposed ? this.widget : undefined;
    }

    protected registerCommands(): void {
        const services = resolveCommitServices(this.container);
        const { commands, menus, changelists } = services;
        const report = (what: string) => (error: unknown) => console.error(`Forge git: could not ${what}`, error);
        const selectedFiles = () => this.view()?.selectedFiles() ?? [];
        const trackedFiles = () => selectedFiles().filter(file => file.listId !== UNVERSIONED_LIST_ID);
        const unversionedFiles = () => selectedFiles().filter(file => file.listId === UNVERSIONED_LIST_ID);
        const listId = () => this.view()?.selectedChangelistId();

        commands.registerCommand({ id: CommitViewCommands.SHOW_DIFF, label: 'Show Diff' }, {
            execute: () => this.view()?.showDiff(),
            isEnabled: () => !!this.view()?.currentFile()
        });
        commands.registerCommand({ id: CommitViewCommands.JUMP_TO_SOURCE, label: 'Jump to Source' }, {
            execute: () => this.view()?.jumpToSource(),
            isEnabled: () => !!this.view()?.currentFile()
        });
        commands.registerCommand({ id: CommitViewCommands.ROLLBACK, label: 'Rollback…' }, {
            execute: () => this.actions.rollback(trackedFiles()).catch(report('roll back')),
            isEnabled: () => trackedFiles().length > 0
        });
        commands.registerCommand({ id: CommitViewCommands.ADD_TO_VCS, label: 'Add to VCS' }, {
            execute: () => this.actions.addToVcs(unversionedFiles()).catch(report('add files')),
            isEnabled: () => unversionedFiles().length > 0,
            isVisible: () => unversionedFiles().length > 0
        });
        commands.registerCommand({ id: CommitViewCommands.MOVE_TO_CHANGELIST, label: 'Move to Another Changelist…' }, {
            execute: () => this.actions.moveToChangelist(trackedFiles().map(file => file.path)).catch(report('move files')),
            isEnabled: () => trackedFiles().length > 0
        });
        commands.registerCommand({ id: CommitViewCommands.NEW_CHANGELIST, label: 'New Changelist…' }, {
            execute: () => this.actions.newChangelist().catch(report('create a changelist'))
        });
        commands.registerCommand({ id: CommitViewCommands.RENAME_CHANGELIST, label: 'Rename Changelist…' }, {
            execute: () => {
                const id = listId();
                if (id) {
                    this.actions.renameChangelist(id).catch(report('rename the changelist'));
                }
            },
            isEnabled: () => !!listId(),
            isVisible: () => !!listId()
        });
        commands.registerCommand({ id: CommitViewCommands.DELETE_CHANGELIST, label: 'Delete Changelist' }, {
            execute: () => {
                const id = listId();
                if (id) {
                    this.actions.deleteChangelist(id).catch(report('delete the changelist'));
                }
            },
            isEnabled: () => !!listId() && changelists.data.lists.length > 1,
            isVisible: () => !!listId()
        });
        commands.registerCommand({ id: CommitViewCommands.SET_ACTIVE_CHANGELIST, label: 'Set Active Changelist' }, {
            execute: () => {
                const id = listId();
                if (id) {
                    changelists.setActive(id);
                }
            },
            isEnabled: () => { const id = listId(); return !!id && id !== changelists.data.activeId; },
            isVisible: () => !!listId()
        });
        commands.registerCommand({ id: CommitViewCommands.REFRESH, label: 'Refresh' }, {
            execute: () => this.view()?.refresh()
        });

        const item = (group: string, commandId: string, order: string) =>
            menus.registerMenuAction([...COMMIT_VIEW_CONTEXT_MENU, group], { commandId, order });
        item('1_navigation', CommitViewCommands.SHOW_DIFF, '1');
        item('1_navigation', CommitViewCommands.JUMP_TO_SOURCE, '2');
        item('2_vcs', CommitViewCommands.ROLLBACK, '1');
        item('2_vcs', CommitViewCommands.ADD_TO_VCS, '2');
        item('3_changelists', CommitViewCommands.MOVE_TO_CHANGELIST, '1');
        item('3_changelists', CommitViewCommands.NEW_CHANGELIST, '2');
        item('3_changelists', CommitViewCommands.SET_ACTIVE_CHANGELIST, '3');
        item('3_changelists', CommitViewCommands.RENAME_CHANGELIST, '4');
        item('3_changelists', CommitViewCommands.DELETE_CHANGELIST, '5');
        item('4_refresh', CommitViewCommands.REFRESH, '1');
    }
}

export function createCommitUi(container: interfaces.Container): CommitUi {
    return new CommitUiImpl(container);
}
