const FOOTPRINT_UNITS: Readonly<Record<string, number>> = { KB: 1 / 1024, MB: 1, GB: 1024 };

/** Parses the "Summary Footprint: 629 MB" line of `footprint` output. */
export function parseFootprintSummaryMb(output: string): number | undefined {
    const match = output.match(/Summary Footprint:\s+([\d.]+)\s+(KB|MB|GB)/);
    return match ? Number(match[1]) * FOOTPRINT_UNITS[match[2]] : undefined;
}
