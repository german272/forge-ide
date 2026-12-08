import type { Event } from '@theia/core/lib/common/event';

/** What the title bar's branch button shows: `⎇ main ↑1 ↓2 ▾`. */
export interface TitleBarBranchState {
    /** Branch name, short commit id when detached, with an operation in progress: "main (rebasing)". */
    readonly label: string;
    /** Commits ahead / behind the upstream (0 hides the arrow). */
    readonly ahead: number;
    readonly behind: number;
    readonly tooltip: string;
}

/**
 * Source of the title bar's branch button, right of the project tabs. Optional: without a provider
 * (or with `state` undefined, e.g. a project not under git) the button is not shown. Bound by a feature
 * package (`git`), so `layout` does not depend on it — like RunConfigurationProvider.
 */
export const TitleBarBranchProvider = Symbol('TitleBarBranchProvider');
export interface TitleBarBranchProvider {
    readonly onDidChange: Event<void>;
    readonly state: TitleBarBranchState | undefined;
    /** Opens (or closes, when open) the branches popup under the button. */
    open(anchor: HTMLElement): void;
}
