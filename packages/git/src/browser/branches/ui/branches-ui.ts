import '../../../../src/browser/branches/style/branches.css';
import { interfaces } from '@theia/core/shared/inversify';
import type { GitPushDialogArgs } from '../../git-frontend-api.js';
import { resultMessage } from '../branch-model.js';
import type { BranchesUi, OpenPopupOptions } from '../branches-api.js';
import { BranchOperations } from './branch-operations.js';
import { BranchesPopup } from './branches-popup.js';
import { PushDialog } from './push-dialog.js';
import { BranchesServices } from './services.js';

/** A press on the open popup's anchor closes it; the click that follows must not reopen it. */
const REOPEN_GUARD_MS = 400;

class BranchesUiImpl implements BranchesUi {

    protected popup: BranchesPopup | undefined;
    protected closedByAnchor: { readonly anchor: HTMLElement; readonly at: number } | undefined;
    protected pushOpen = false;

    constructor(protected readonly services: BranchesServices, protected readonly operations: BranchOperations) { }

    get isPopupOpen(): boolean {
        return !!this.popup && !this.popup.isDisposed;
    }

    togglePopup(options: OpenPopupOptions): void {
        if (this.popup && !this.popup.isDisposed) {
            this.popup.dispose();
            return;
        }
        const guard = this.closedByAnchor;
        if (guard && options.anchor === guard.anchor && performance.now() - guard.at < REOPEN_GUARD_MS) {
            this.closedByAnchor = undefined;
            return;
        }
        if (this.services.repositories.repositories.length === 0) {
            this.services.messages.info('The project is not under Git');
            return;
        }
        this.popup = new BranchesPopup(this.services, this.operations, options, popup => {
            if (popup.anchorPressed && popup.anchor) {
                this.closedByAnchor = { anchor: popup.anchor, at: performance.now() };
            }
            if (this.popup === popup) {
                this.popup = undefined;
            }
        });
    }

    async openPushDialog(args?: GitPushDialogArgs): Promise<void> {
        if (this.pushOpen) {
            return;
        }
        this.popup?.dispose();
        const repo = this.services.repository(args?.repo);
        if (!repo) {
            this.services.messages.info('Push: the project is not under Git');
            return;
        }
        const status = this.services.repositories.getStatus(repo.root);
        const branch = args?.branch ?? (status && !status.branch.detached ? status.branch.head : undefined);
        if (!branch) {
            this.services.messages.warn('Push: HEAD is detached. Check out a branch first.');
            return;
        }
        this.pushOpen = true;
        try {
            const dialog = new PushDialog(this.services, repo, branch);
            const pushed = await dialog.loadAndOpen();
            if (pushed) {
                this.operations.report(resultMessage('Push', pushed.result, pushed.success));
            }
        } catch (error) {
            this.services.messages.error(`Push: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            this.pushOpen = false;
        }
    }

    async updateProject(): Promise<void> {
        this.popup?.dispose();
        await this.services.repositories.ready;
        await this.operations.updateProject(this.services.repositories.repositories);
    }

    async fetchAll(): Promise<void> {
        await this.services.repositories.ready;
        await this.operations.fetch(this.services.repositories.repositories);
    }
}

export function createBranchesUi(container: interfaces.Container): BranchesUi {
    const services = new BranchesServices(container);
    return new BranchesUiImpl(services, new BranchOperations(services));
}
