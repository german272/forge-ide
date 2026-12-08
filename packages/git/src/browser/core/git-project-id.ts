/**
 * The id changelists are stored under (`~/.forge/projects/<id>/changelists.json`). Bound by the
 * electron-browser module to the ProjectService id of this view; without it (a standalone window) the
 * changelists service falls back to a hash of the project root.
 */
export const GitProjectIdProvider = Symbol('GitProjectIdProvider');
export interface GitProjectIdProvider {
    projectId(): string | undefined;
}
