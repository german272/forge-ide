/**
 * Forge's own data folder: `$FORGE_HOME`, or `~/.forge` (stage 4+). Tests point FORGE_HOME to a temp folder.
 * Pure helpers without Node imports so they can be shared; callers pass `os.homedir()` and the env.
 */
export function forgeHomeDir(env: Readonly<Record<string, string | undefined>>, homeDir: string): string {
    return env.FORGE_HOME || `${homeDir.replace(/\/+$/, '')}/.forge`;
}

/**
 * Marker file of the first-run dialog (stage 7): `<FORGE_HOME>/first-run.json`. When it exists the dialog is
 * not shown. The benchmark / e2e launcher writes it into the throwaway FORGE_HOME unless a test asks for
 * the first run.
 */
export const FIRST_RUN_MARKER_FILE = 'first-run.json';

/** URL query parameter carrying the project id of a project view (`index.html?…&forgeProject=<id>#<root>`). */
export const FORGE_PROJECT_QUERY = 'forgeProject';

/** Project id of a frontend from its `location.search`; undefined in a standalone Theia window. */
export function forgeProjectIdFromSearch(search: string): string | undefined {
    const value = new URLSearchParams(search).get(FORGE_PROJECT_QUERY);
    return value || undefined;
}
