/**
 * First-run contract (stage 7). The backend owns the marker `<FORGE_HOME>/first-run.json` (see
 * `FIRST_RUN_MARKER_FILE` in @forge/core); several project views may start at once, so the dialog is claimed
 * atomically: only the view whose `claim()` returns true shows it.
 */
export const FIRST_RUN_SERVICE_PATH = '/services/forge-first-run';

export type FirstRunKeymap = 'webstorm' | 'vscode';
export type FirstRunTheme = 'forge-dark' | 'forge-light';

export interface FirstRunChoice {
    readonly keymap: FirstRunKeymap;
    readonly theme: FirstRunTheme;
    readonly completedAt: number;
}

export interface FirstRunServer {
    /** True exactly once per FORGE_HOME (no marker yet and no other view claimed it in this backend). */
    claim(): Promise<boolean>;
    /** Writes the marker with the choice (also when the dialog is dismissed: defaults are stored). */
    complete(choice: FirstRunChoice): Promise<void>;
    getChoice(): Promise<FirstRunChoice | undefined>;
}
