import { OpenViewArguments } from '@theia/core/lib/browser/shell/view-contribution';
import { inject, injectable } from '@theia/core/shared/inversify';
import { ScmContribution, SCM_VIEW_CONTAINER_ID } from '@theia/scm/lib/browser/scm-contribution';
import { ScmWidget } from '@theia/scm/lib/browser/scm-widget';
import { ToolWindowId } from '@forge/core';
import { ToolWindowManager } from '@forge/layout/lib/browser/tool-window-manager';

/**
 * Theia's Source Control view is replaced by the Forge Commit tool window. Rebound in place of
 * ScmContribution (its status bar, decorations and SCM API for plugins stay), so:
 * - the view is never opened on a fresh layout and is closed if an older layout restores it
 *   (it has no stripe button and showed only collapsed headers in a narrow panel);
 * - "View: Source Control", scmView:toggle (Ctrl/Cmd+Shift+G) and plugins' workbench.view.scm
 *   open the Commit tool window instead.
 */
@injectable()
export class ForgeStockScmContribution extends ScmContribution {

    @inject(ToolWindowManager) protected readonly toolWindows!: ToolWindowManager;

    override async initializeLayout(): Promise<void> {
        // The stock view is not part of the Forge layout.
    }

    override async openView(args: Partial<OpenViewArguments> = {}): Promise<ScmWidget> {
        // Without activate / reveal / toggle the caller only wants the widget (as in Theia): the plugin view
        // registry calls openView() at startup for plugins with views in the SCM container (GitLens), and showing
        // Commit then would steal focus, e.g. from Find Action while it is being typed into.
        if (args.toggle) {
            this.toolWindows.toggle(ToolWindowId.COMMIT, 'command');
        } else if (args.activate || args.reveal) {
            await this.toolWindows.show(ToolWindowId.COMMIT, !!args.activate);
        }
        // Callers get the (detached) stock widget they expect; it is never added to the shell.
        return this.widget;
    }

    onDidInitializeLayout(): void {
        if (this.shell.getWidgetById(SCM_VIEW_CONTAINER_ID)) {
            void this.shell.closeWidget(SCM_VIEW_CONTAINER_ID);
        }
    }
}
