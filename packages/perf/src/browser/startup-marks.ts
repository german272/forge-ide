import { ALL_FORGE_MARKS, ForgeMark, ForgeMarkName } from '@forge/core';

export interface StartupPhase {
    readonly name: ForgeMarkName;
    /** Milliseconds since the renderer's time origin. */
    readonly at: number;
    /** Milliseconds since the previous recorded phase. */
    readonly delta: number;
}

export function markOnce(name: ForgeMarkName): void {
    if (performance.getEntriesByName(name, 'mark').length === 0) {
        performance.mark(name);
    }
}

export function readStartupPhases(): StartupPhase[] {
    let previous = 0;
    const phases: StartupPhase[] = [];
    for (const name of ALL_FORGE_MARKS) {
        const entry = performance.getEntriesByName(name, 'mark')[0];
        if (entry) {
            phases.push({ name, at: entry.startTime, delta: entry.startTime - previous });
            previous = entry.startTime;
        }
    }
    return phases;
}

export { ForgeMark };
