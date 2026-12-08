import { describeMissing, DependencyStatus, needsInstall } from './dependency-check.js';

/** What the status bar shows for the project's dependencies (pure: the contribution renders it). */

export type InstallPhase = 'idle' | 'installing' | 'failed';

export const DEPENDENCY_STATUS_ID = 'forge-deps';
export const DEPENDENCY_ACTION_ID = 'forge-deps-install';
/** Left side, right after the breadcrumbs (layout's status-bar-order clamps left entries below them). */
export const DEPENDENCY_STATUS_PRIORITY = 999_000;

export interface IndicatorEntry {
    readonly id: string;
    /** Theia status bar text: `$(codicon)` for icons. */
    readonly text: string;
    readonly tooltip: string;
    readonly className: string;
    readonly priority: number;
}

export function dependencyIndicator(status: DependencyStatus | undefined, phase: InstallPhase): IndicatorEntry[] {
    if (phase === 'installing' && status) {
        return [{
            id: DEPENDENCY_STATUS_ID,
            text: '$(sync~spin) Installing dependencies…',
            tooltip: `Running \`${status.installCommand}\`. Click to show the terminal.`,
            className: 'forge-deps-status forge-deps-installing',
            priority: DEPENDENCY_STATUS_PRIORITY
        }];
    }
    if (!status || !needsInstall(status)) {
        return [];
    }
    const failed = phase === 'failed';
    return [{
        id: DEPENDENCY_STATUS_ID,
        text: '$(warning) Dependencies not installed',
        tooltip: failed ? `\`${status.installCommand}\` failed: see the install terminal. ${describeMissing(status)}` : describeMissing(status),
        className: 'forge-deps-status forge-deps-missing',
        priority: DEPENDENCY_STATUS_PRIORITY
    }, {
        id: DEPENDENCY_ACTION_ID,
        text: failed ? 'Retry' : 'Install',
        tooltip: `Run \`${status.installCommand}\` in the project root`,
        className: 'forge-deps-action',
        priority: DEPENDENCY_STATUS_PRIORITY - 1
    }];
}
