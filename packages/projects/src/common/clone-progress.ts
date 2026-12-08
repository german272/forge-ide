/**
 * Pure parsing of `git clone --progress` stderr. Git rewrites a progress line with `\r` and ends
 * phases and messages with `\n`; the remote's lines come prefixed with `remote: `.
 */

export interface CloneProgressLine {
    /** e.g. `Receiving objects` (without the `remote: ` prefix). */
    readonly phase: string;
    /** 0…100 of this phase. */
    readonly percent: number;
}

const PROGRESS_LINE = /^(?:remote:\s*)?([A-Za-z][A-Za-z ]*?):\s+(\d{1,3})%/;

/** `Receiving objects:  42% (420/1000), 1.2 MiB | 2 MiB/s` → `{ phase: 'Receiving objects', percent: 42 }`. */
export function parseProgressLine(line: string): CloneProgressLine | undefined {
    const match = PROGRESS_LINE.exec(line.trim());
    if (!match) {
        return undefined;
    }
    const percent = Math.min(100, Number(match[2]));
    return { phase: match[1], percent };
}

/** Share of the whole clone per phase: [start, end] in percent. Receiving dominates the time. */
const PHASE_RANGES: ReadonlyArray<readonly [RegExp, number, number]> = [
    [/^(Enumerating|Counting|Compressing) objects$/, 0, 5],
    [/^Receiving objects$/, 5, 80],
    [/^Resolving deltas$/, 80, 95],
    [/^(Updating|Checking out) files$/, 95, 100]
];

/** Overall 0…100 of the clone for a phase's percent; undefined for phases it does not know. */
export function overallClonePercent(progress: CloneProgressLine): number | undefined {
    for (const [pattern, start, end] of PHASE_RANGES) {
        if (pattern.test(progress.phase)) {
            return Math.round(start + (end - start) * progress.percent / 100);
        }
    }
    return undefined;
}

/**
 * Splits stderr chunks into lines (on `\r` and `\n`) and keeps the last non-progress lines for the
 * error message (`fatal: repository … not found`).
 */
export class CloneOutputBuffer {

    protected partial = '';
    protected readonly messages: string[] = [];

    constructor(protected readonly keepMessages = 10) { }

    /** Complete lines of this chunk (a trailing partial line waits for the next chunk). */
    push(chunk: string): string[] {
        const parts = (this.partial + chunk).split(/\r\n|\r|\n/);
        this.partial = parts.pop() ?? '';
        const lines = parts.filter(line => line.trim().length > 0);
        lines.forEach(line => this.remember(line));
        return lines;
    }

    /** The partial line at the end of the output, if any (call once the process has exited). */
    end(): string[] {
        const rest = this.partial.trim() ? [this.partial] : [];
        this.partial = '';
        rest.forEach(line => this.remember(line));
        return rest;
    }

    /** Last non-progress lines, oldest first. */
    tail(): string {
        return this.messages.join('\n');
    }

    protected remember(line: string): void {
        if (parseProgressLine(line)) {
            return;
        }
        this.messages.push(line.trimEnd());
        if (this.messages.length > this.keepMessages) {
            this.messages.shift();
        }
    }
}
