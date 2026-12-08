import { inject, injectable } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { FrontendApplicationStateService } from '@theia/core/lib/browser/frontend-application-state';
import { StatusBar, StatusBarAlignment } from '@theia/core/lib/browser/status-bar/status-bar-types';
import { CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { ForgeTerminalCommands } from '@forge/core';
import type { DependencyStatus } from '../../common/dependency-check.js';
import { dependencyIndicator, InstallPhase } from '../../common/dependency-indicator.js';
import { ForgeTerminalClientImpl, ForgeTerminalServerProvider } from '../service/terminal-client.js';
import { ForgeTerminalService } from '../terminal-service-api.js';

/** Script-tab id of the install terminal (one per project, reused by every install). */
export const INSTALL_TASK_ID = 'forge:install-dependencies';
const START_IDLE_TIMEOUT_MS = 3000;

/**
 * Red «Dependencies not installed · Install» on the left of the status bar when the root package.json's
 * packages are missing (spec «Скрипты проекта в один клик»). The check runs in the backend
 * (DependencyService), which also reports node_modules changes; a click runs the project's package
 * manager in the `install` terminal tab.
 */
@injectable()
export class DependencyStatusContribution implements FrontendApplicationContribution, CommandContribution {

    @inject(StatusBar) protected readonly statusBar!: StatusBar;
    @inject(ForgeTerminalService) protected readonly terminals!: ForgeTerminalService;
    @inject(ForgeTerminalClientImpl) protected readonly client!: ForgeTerminalClientImpl;
    @inject(ForgeTerminalServerProvider) protected readonly serverProvider!: ForgeTerminalServerProvider;
    @inject(WorkspaceService) protected readonly workspaceService!: WorkspaceService;
    @inject(FrontendApplicationStateService) protected readonly appState!: FrontendApplicationStateService;

    protected readonly toDispose = new DisposableCollection();
    protected root: string | undefined;
    protected status: DependencyStatus | undefined;
    protected phase: InstallPhase = 'idle';
    protected installTabId: string | undefined;
    /** Drops answers of checks that a newer one superseded. */
    protected checkSeq = 0;
    protected shown = new Set<string>();

    registerCommands(commands: CommandRegistry): void {
        commands.registerCommand({ id: ForgeTerminalCommands.INSTALL_DEPENDENCIES, label: 'Install Dependencies', category: 'Forge' }, {
            execute: () => this.install()
        });
    }

    onStart(): void {
        this.appState.reachedState('ready').then(() => {
            const start = () => this.start();
            if (typeof requestIdleCallback === 'function') {
                requestIdleCallback(start, { timeout: START_IDLE_TIMEOUT_MS });
            } else {
                setTimeout(start, 0);
            }
        });
    }

    onStop(): void {
        this.toDispose.dispose();
    }

    protected start(): void {
        this.toDispose.pushAll([
            this.client.onDependenciesChangedReceived(root => {
                // The backend reports the normalized root it checked (status.root).
                if ((root === this.root || root === this.status?.root) && this.phase !== 'installing') {
                    this.refresh();
                }
            }),
            this.workspaceService.onWorkspaceChanged(() => {
                this.phase = 'idle';
                this.installTabId = undefined;
                this.refresh();
            }),
            this.terminals.onDidFinishCommand(({ sessionId, exitCode }) => {
                if (this.phase === 'installing' && this.terminals.getSession(sessionId)?.scriptId === INSTALL_TASK_ID) {
                    this.finishInstall(exitCode === 0);
                }
            }),
            this.terminals.onDidChange(() => {
                // The install tab was closed while installing: show the real state again.
                if (this.phase === 'installing' && this.installTabId !== undefined && !this.terminals.getTab(this.installTabId)) {
                    this.finishInstall(true);
                }
            })
        ]);
        this.refresh();
    }

    protected currentRoot(): string | undefined {
        return this.workspaceService.tryGetRoots()[0]?.resource.path.fsPath();
    }

    protected async refresh(): Promise<void> {
        const seq = ++this.checkSeq;
        const root = this.currentRoot();
        this.root = root;
        let status: DependencyStatus | undefined;
        if (root !== undefined) {
            try {
                status = await this.serverProvider().checkDependencies(root);
            } catch {
                status = undefined;
            }
        }
        if (seq !== this.checkSeq) {
            return;
        }
        this.status = status;
        if (status?.state === 'installed' && this.phase === 'failed') {
            this.phase = 'idle';
        }
        this.render();
    }

    protected async install(): Promise<void> {
        if (this.phase === 'installing') {
            if (this.installTabId !== undefined) {
                await this.terminals.activateTab(this.installTabId, { focus: true });
            }
            return;
        }
        const status = this.status;
        if (!status || this.root === undefined) {
            return;
        }
        this.phase = 'installing';
        this.render();
        try {
            const tab = await this.terminals.runTask({ id: INSTALL_TASK_ID, name: 'install', cwd: this.root, command: status.installCommand });
            this.installTabId = tab.id;
        } catch {
            this.phase = 'failed';
            this.render();
        }
    }

    protected finishInstall(succeeded: boolean): void {
        this.phase = succeeded ? 'idle' : 'failed';
        this.refresh();
    }

    protected render(): void {
        const entries = dependencyIndicator(this.status, this.phase);
        const next = new Set(entries.map(entry => entry.id));
        for (const id of this.shown) {
            if (!next.has(id)) {
                this.statusBar.removeElement(id);
            }
        }
        for (const entry of entries) {
            this.statusBar.setElement(entry.id, {
                text: entry.text,
                tooltip: entry.tooltip,
                className: entry.className,
                alignment: StatusBarAlignment.LEFT,
                priority: entry.priority,
                command: ForgeTerminalCommands.INSTALL_DEPENDENCIES
            });
        }
        this.shown = next;
    }
}
