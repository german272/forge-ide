/** Pure helpers for the project tabs in the title bar. */

/** Theme tokens of the project avatar colour (packages/theme `project-1…6`). */
export const PROJECT_COLOR_TOKENS: readonly string[] = [1, 2, 3, 4, 5, 6].map(n => `--forge-project-${n}`);

/** Stable colour token for a project, derived from its location (FNV-1a hash). */
export function projectColorToken(key: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < key.length; i++) {
        hash ^= key.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return PROJECT_COLOR_TOKENS[hash % PROJECT_COLOR_TOKENS.length];
}

/**
 * Name shown in the tab: the folder name, or the workspace file name without its extension
 * (`shop.theia-workspace` → `shop`).
 */
export function projectDisplayName(baseName: string, isDirectory: boolean): string {
    if (isDirectory) {
        return baseName;
    }
    const dot = baseName.lastIndexOf('.');
    return dot > 0 ? baseName.slice(0, dot) : baseName;
}

/**
 * Drag-and-drop of a project tab: the index to pass to `move(id, toIndex)` when the tab at `from` is dropped
 * on the tab at `over`, on its left half (`before`) or right half. `toIndex` is the final position of the
 * moved tab; undefined when nothing changes.
 */
export function tabDropIndex(from: number, over: number, before: boolean): number | undefined {
    if (from < 0 || over < 0) {
        return undefined;
    }
    let target = before ? over : over + 1;
    if (from < target) {
        target -= 1;
    }
    return target === from ? undefined : target;
}
