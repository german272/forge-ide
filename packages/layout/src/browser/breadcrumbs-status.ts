import { inject, injectable } from '@theia/core/shared/inversify';
import { Widget } from '@theia/core/shared/@lumino/widgets';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { NavigatableWidget } from '@theia/core/lib/browser/navigatable-types';
import { StatusBar, StatusBarAlignment } from '@theia/core/lib/browser/status-bar/status-bar-types';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { BREADCRUMBS_STATUS_ID } from '../common/status-bar-order.js';
import { collapseBreadcrumbs, computeBreadcrumbs, formatBreadcrumbs } from '../common/breadcrumbs.js';

/** Reveals the file in the Project tree (Theia navigator command). */
export const REVEAL_IN_PROJECT_COMMAND = 'navigator.reveal';

/**
 * `project › src › … › file` of the active editor at the left of the status bar. Follows the
 * current main-area widget; focusing a tool window keeps the last editor's path, like WebStorm.
 */
@injectable()
export class BreadcrumbsStatus {

    @inject(ApplicationShell) protected readonly shell!: ApplicationShell;
    @inject(StatusBar) protected readonly statusBar!: StatusBar;
    @inject(WorkspaceService) protected readonly workspaceService!: WorkspaceService;

    protected lastText: string | undefined;

    start(): void {
        this.shell.onDidChangeCurrentWidget(({ newValue }) => this.onCurrentChanged(newValue ?? undefined));
        this.shell.onDidRemoveWidget(() => {
            if (this.shell.getWidgets('main').length === 0) {
                this.clear();
            }
        });
        this.workspaceService.onWorkspaceChanged(() => this.onCurrentChanged(this.shell.getCurrentWidget('main')));
        this.onCurrentChanged(this.shell.getCurrentWidget('main'));
    }

    protected onCurrentChanged(widget: Widget | undefined): void {
        if (!widget || this.shell.getAreaFor(widget) !== 'main') {
            return;
        }
        const uri = NavigatableWidget.getUri(widget);
        if (!uri) {
            this.clear();
            return;
        }
        const roots = this.workspaceService.tryGetRoots().map(root => ({ uri: root.resource.toString(), name: root.resource.path.base }));
        const segments = computeBreadcrumbs(roots, uri.toString());
        const text = formatBreadcrumbs(collapseBreadcrumbs(segments));
        if (text === this.lastText) {
            return;
        }
        this.lastText = text;
        this.statusBar.setElement(BREADCRUMBS_STATUS_ID, {
            text,
            alignment: StatusBarAlignment.LEFT,
            tooltip: uri.path.fsPath(),
            command: REVEAL_IN_PROJECT_COMMAND,
            arguments: [uri],
            className: 'forge-breadcrumbs'
        });
    }

    protected clear(): void {
        if (this.lastText !== undefined) {
            this.lastText = undefined;
            this.statusBar.removeElement(BREADCRUMBS_STATUS_ID);
        }
    }
}
