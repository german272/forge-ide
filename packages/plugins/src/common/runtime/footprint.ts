const UNITS: Readonly<Record<string, number>> = { B: 1 / (1024 * 1024), KB: 1 / 1024, MB: 1, GB: 1024 };

/**
 * Footprint of one process from macOS `footprint -p <pid>` output, MB: the summary line when present,
 * otherwise the process header (`Electron [123]: 64-bit    Footprint: 182 MB (16384 bytes per page)`).
 */
export function parseProcessFootprintMb(output: string): number | undefined {
    const match = output.match(/Summary Footprint:\s+([\d.]+)\s+(B|KB|MB|GB)\b/)
        ?? output.match(/\[\d+\]:[^\n]*?Footprint:\s+([\d.]+)\s+(B|KB|MB|GB)\b/);
    if (!match) {
        return undefined;
    }
    const value = Number(match[1]) * UNITS[match[2]];
    return Number.isFinite(value) ? Math.round(value * 10) / 10 : undefined;
}
