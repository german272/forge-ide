import { inject, injectable } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { PreferenceService } from '@theia/core/lib/common/preferences/preference-service';
import URI from '@theia/core/lib/common/uri';
import { MonacoWorkspace } from '@theia/monaco/lib/browser/monaco-workspace';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { ForgeMeasure } from '@forge/core';
import type { GitChange, GitSettings, GitStatus } from '../../common/git-protocol.js';
import { AUTO_FETCH_MINUTES_PREFERENCE, DEFAULT_AUTO_FETCH_MINUTES } from '../../common/git-preferences.js';
import { GitRepositoriesImpl } from './git-repositories.js';
import { relativeTo, trimSlash } from './git-paths.js';

/** Upper bound for waiting for an idle period before opening the project in GitService. */
const START_IDLE_TIMEOUT_MS = 2000;
/** A save measure that never completes (git failed) is dropped after this long. */
const SAVE_MEASURE_TIMEOUT_MS = 10_000;

interface PendingSave {
    readonly repo: string;
    readonly path: string;
    readonly start: number;
    readonly before: string;
    done: boolean;
    readonly timer: number;
}

function changeSignature(change: GitChange | undefined): string {
    return change ? `${change.kind}:${change.xy}:${change.origPath ?? ''}` : '';
}

/**
 * Starts the git model after the first frame (layout initialized + idle), pushes GitSettings, refreshes the
 * status of saved files right away (no watcher debounce) and records ForgeMeasure.GitStatusAfterSave.
 */
@injectable()
export class GitCoreContribution implements FrontendApplicationContribution {

    @inject(GitRepositoriesImpl) protected readonly repositories!: GitRepositoriesImpl;
    @inject(WorkspaceService) protected readonly workspaceService!: WorkspaceService;
    @inject(PreferenceService) protected readonly preferences!: PreferenceService;
    @inject(MonacoWorkspace) protected readonly monacoWorkspace!: MonacoWorkspace;

    protected readonly pendingSaves = new Set<PendingSave>();

    onDidInitializeLayout(): void {
        const start = () => this.start().catch(error => console.error('Forge git: could not start', error));
        if (typeof requestIdleCallback === 'function') {
            requestIdleCallback(start, { timeout: START_IDLE_TIMEOUT_MS });
        } else {
            setTimeout(start, 0);
        }
    }

    protected settings(): GitSettings {
        const minutes = this.preferences.get<number>(AUTO_FETCH_MINUTES_PREFERENCE, DEFAULT_AUTO_FETCH_MINUTES);
        return { autoFetchMinutes: typeof minutes === 'number' && minutes >= 0 ? minutes : DEFAULT_AUTO_FETCH_MINUTES };
    }

    protected async start(): Promise<void> {
        const roots = this.workspaceService.tryGetRoots().length > 0 ? this.workspaceService.tryGetRoots() : await this.workspaceService.roots;
        const root = roots[0]?.resource;
        const projectRoot = root && root.scheme === 'file' ? trimSlash(root.path.fsPath()) : undefined;
        this.preferences.onPreferenceChanged(change => {
            if (change.preferenceName === AUTO_FETCH_MINUTES_PREFERENCE) {
                this.repositories.updateSettings(this.settings()).catch(error => console.warn('Forge git: could not send the settings', error));
            }
        });
        this.repositories.onDidChangeStatus(status => this.onStatus(status));
        this.monacoWorkspace.onDidSaveTextDocument(model => this.onSaved(new URI(model.uri)));
        await this.repositories.start(projectRoot, this.settings());
    }

    protected onSaved(uri: URI): void {
        const start = performance.now();
        if (uri.scheme !== 'file') {
            return;
        }
        const file = trimSlash(uri.path.fsPath());
        const repository = this.repositories.repositoryOf(file);
        const path = repository ? relativeTo(repository.root, file) : undefined;
        if (!repository || !path) {
            return;
        }
        const before = changeSignature(this.repositories.changeOf(file)?.change);
        const pending: PendingSave = {
            repo: repository.root,
            path,
            start,
            before,
            done: false,
            timer: window.setTimeout(() => this.pendingSaves.delete(pending), SAVE_MEASURE_TIMEOUT_MS)
        };
        this.pendingSaves.add(pending);
        this.repositories.refreshFiles([file]).then(
            () => this.finish(pending),
            error => {
                console.warn('Forge git: could not refresh the saved file', error);
                this.drop(pending);
            }
        );
    }

    protected onStatus(status: GitStatus): void {
        for (const pending of this.pendingSaves) {
            if (pending.repo !== status.repo) {
                continue;
            }
            const now = changeSignature(status.changes.find(change => change.path === pending.path));
            if (now !== pending.before) {
                this.finish(pending);
            }
        }
    }

    protected drop(pending: PendingSave): void {
        pending.done = true;
        window.clearTimeout(pending.timer);
        this.pendingSaves.delete(pending);
    }

    /** Ends the measure after the frame that painted the new status (a task queued from rAF runs after paint). */
    protected finish(pending: PendingSave): void {
        if (pending.done) {
            return;
        }
        this.drop(pending);
        requestAnimationFrame(() => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => {
                channel.port1.close();
                const end = performance.now();
                try {
                    performance.measure(ForgeMeasure.GitStatusAfterSave, {
                        start: Math.min(pending.start, end),
                        end,
                        detail: { repo: pending.repo, path: pending.path }
                    });
                } catch (error) {
                    console.warn('Forge git: could not record the save measure', error);
                }
            };
            channel.port2.postMessage(undefined);
        });
    }
}
