import { inject, injectable } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { ForgeMark, ForgeMeasure, ProjectMeasureDetail } from '@forge/core';
import { ProjectService } from './project-service.js';

const MARK_WAIT_LIMIT_MS = 60_000;

/**
 * ForgeMeasure.ProjectSwitch (a warm view shown → its first frame) and ForgeMeasure.ProjectWake
 * (a new view for a hibernated project → layout and workspace ready). The user action happened in
 * another view, so the start is an epoch time from main; the duration goes into `detail`.
 */
@injectable()
export class ProjectPerf implements FrontendApplicationContribution {

    @inject(ProjectService) protected readonly projects!: ProjectService;

    initialize(): void {
        this.projects.onDidActivate(info => {
            if (info.kind === 'switch') {
                // rAF runs once the shown view paints its next frame.
                requestAnimationFrame(() => this.record(ForgeMeasure.ProjectSwitch, info.startedAt));
            }
        });
        this.projects.hello().then(result => {
            if (result.activation?.kind === 'wake') {
                this.recordWhenInteractive(result.activation.startedAt);
            }
        }, () => { /* reported by ProjectService */ });
    }

    /** Waits for both readiness marks (observer, no polling); the later one is the end of the measure. */
    protected recordWhenInteractive(startedAt: number): void {
        const wanted: readonly string[] = [ForgeMark.LayoutReady, ForgeMark.WorkspaceReady];
        const check = (): boolean => {
            const marks = wanted.map(name => performance.getEntriesByName(name, 'mark')[0]);
            if (marks.some(mark => !mark)) {
                return false;
            }
            this.record(ForgeMeasure.ProjectWake, startedAt, Math.max(...marks.map(mark => mark.startTime)));
            return true;
        };
        if (check()) {
            return;
        }
        const observer = new PerformanceObserver(list => {
            if (list.getEntries().some(entry => wanted.includes(entry.name)) && check()) {
                observer.disconnect();
                window.clearTimeout(timeout);
            }
        });
        observer.observe({ type: 'mark' });
        const timeout = window.setTimeout(() => observer.disconnect(), MARK_WAIT_LIMIT_MS);
    }

    /** `end`: this view's performance time of the end (default: now). */
    protected record(name: string, startedAt: number, end: number = performance.now()): void {
        const detail: ProjectMeasureDetail = { projectId: this.projects.projectId, startedAt, durationMs: performance.timeOrigin + end - startedAt };
        const start = Math.min(end, Math.max(0, startedAt - performance.timeOrigin));
        performance.measure(name, { start, end, detail });
    }
}
