/**
 * Colour of a project's tab dot: one of the theme tokens `--forge-project-1` … `--forge-project-6`
 * (packages/theme). A new project gets the least used token among open and recent projects,
 * ties go to the lowest index. A project reopened from Recent keeps its colour (the registry
 * reuses the recent entry).
 */

export const PROJECT_COLOR_COUNT = 6;

export function projectColorToken(index: number): string {
    return `--forge-project-${index}`;
}

export const PROJECT_COLORS: readonly string[] = Array.from({ length: PROJECT_COLOR_COUNT }, (_, i) => projectColorToken(i + 1));

export function isProjectColor(value: unknown): value is string {
    return typeof value === 'string' && PROJECT_COLORS.includes(value);
}

/** The least used colour among `used` (colours of open and recent projects); ties → lowest index. */
export function pickProjectColor(used: Iterable<string>): string {
    const counts = new Map<string, number>(PROJECT_COLORS.map(color => [color, 0]));
    for (const color of used) {
        const count = counts.get(color);
        if (count !== undefined) {
            counts.set(color, count + 1);
        }
    }
    let best = PROJECT_COLORS[0];
    let bestCount = Number.POSITIVE_INFINITY;
    for (const color of PROJECT_COLORS) {
        const count = counts.get(color) ?? 0;
        if (count < bestCount) {
            best = color;
            bestCount = count;
        }
    }
    return best;
}
