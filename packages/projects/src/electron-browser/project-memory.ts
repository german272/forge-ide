import { inject, injectable } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { FrontendApplicationStateService } from '@theia/core/lib/browser/frontend-application-state';
import { MemoryReclaimScheduler, snapshotLeavesGarbage } from '../common/memory-reclaim.js';
import { ProjectsSnapshot } from '../common/projects-protocol.js';
import { ProjectService } from './project-service.js';

/**
 * V8's `--expose-gc` function. A regular major GC: 'last-resort' gives ~80 MB more back but shrinks the
 * heap limits, and the next view to start (a wake) then takes ~700 ms instead of ~350 ms.
 */
interface GcOptions {
    readonly type: 'major' | 'minor';
    readonly execution: 'sync' | 'async';
    readonly flavor: 'regular' | 'last-resort';
}
type GcGlobal = typeof globalThis & { gc?: (options?: GcOptions) => void };

/**
 * Gives the shared renderer's garbage back after switches, wakes and hibernations (see
 * common/memory-reclaim.ts). Only the active view collects: one GC covers every view of the process.
 */
@injectable()
export class ProjectMemoryReclaimer implements FrontendApplicationContribution {

    @inject(ProjectService) protected readonly projects!: ProjectService;
    @inject(FrontendApplicationStateService) protected readonly appState!: FrontendApplicationStateService;

    protected previous: ProjectsSnapshot | undefined;
    protected idleHandle: number | undefined;
    protected readonly scheduler = new MemoryReclaimScheduler(() => this.collect(), {
        setTimeout: (callback, ms) => window.setTimeout(callback, ms),
        clearTimeout: handle => window.clearTimeout(handle as number),
        now: () => Date.now()
    });

    onStart(): void {
        if (typeof (globalThis as GcGlobal).gc !== 'function') {
            return;
        }
        // Startup (and a wake, which starts a new view) leaves its garbage too.
        this.appState.reachedState('ready').then(() => this.requestIfActive());
        this.projects.onDidActivate(() => this.scheduler.request());
        this.projects.onDidChange(snapshot => {
            const leavesGarbage = snapshotLeavesGarbage(this.previous, snapshot);
            this.previous = snapshot;
            if (leavesGarbage) {
                this.requestIfActive();
            }
        });
    }

    onStop(): void {
        this.scheduler.dispose();
    }

    /** Resolves once no GC is waiting (benchmarks sample memory after it). */
    async settled(): Promise<void> {
        while (this.scheduler.pending || this.idleHandle !== undefined) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }

    protected requestIfActive(): void {
        if (this.projects.isActive) {
            this.scheduler.request();
        }
    }

    protected collect(): void {
        if (!this.projects.isActive) {
            return;
        }
        // A full GC pauses the renderer for ~30–100 ms: only when nothing else is going on.
        this.idleHandle = window.requestIdleCallback(() => {
            this.idleHandle = undefined;
            if (this.projects.isActive) {
                (globalThis as GcGlobal).gc?.({ type: 'major', execution: 'sync', flavor: 'regular' });
            }
        }, { timeout: 5000 });
    }
}
