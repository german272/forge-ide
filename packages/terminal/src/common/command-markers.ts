/**
 * Pure bookkeeping of shell-integration commands inside one terminal buffer (no Theia / xterm
 * imports): parsing of the OSC payloads our shell scripts emit, the per-command line ranges and
 * exit codes, navigation between commands and extraction of a command's output text.
 *
 * Event order emitted by the scripts for one command:
 *
 *     OSC 133;A  prompt starts         OSC 133;B  prompt ends (user types)
 *     OSC 633;E;<command line>         OSC 133;C  command executed, output starts
 *     ... output ...                   OSC 133;D;<exit code>  command finished
 *     OSC 7;file://host/cwd            (any time the cwd changes)
 *
 * Line positions are held as {@link LineRef}s (xterm `IMarker`s in the app): they follow the buffer
 * when the scrollback is trimmed and become disposed when their line goes away.
 */

/** A line anchor that follows buffer changes (structurally compatible with xterm's `IMarker`). */
export interface LineRef {
    readonly line: number;
    readonly isDisposed: boolean;
    dispose(): void;
}

export interface BufferPosition<R extends LineRef> {
    readonly ref: R;
    /** Column of the cursor when the event arrived (0-based). */
    readonly col: number;
}

export interface TrackedCommand<R extends LineRef> {
    /** Sequential id inside one tracker. */
    readonly id: number;
    /** Line of the prompt (OSC 133;A). */
    readonly prompt: R;
    /** Command line as reported by OSC 633;E. */
    command?: string;
    /** Where the output starts (OSC 133;C). Released once a newer command finished. */
    output?: BufferPosition<R>;
    /** Where the output ends (OSC 133;D). Released once a newer command finished. */
    end?: BufferPosition<R>;
    /** Exit code from OSC 133;D (undefined when the shell did not report one). */
    exitCode?: number;
    finished: boolean;
}

/** Events of our shell integration, parsed from OSC payloads. */
export type ShellIntegrationEvent =
    | { readonly kind: 'promptStart' }
    | { readonly kind: 'promptEnd' }
    | { readonly kind: 'commandExecuted' }
    | { readonly kind: 'commandFinished'; readonly exitCode?: number }
    | { readonly kind: 'commandLine'; readonly command: string }
    | { readonly kind: 'cwd'; readonly path: string };

/** Parses an exit code (`0`, `130`, `-1`); anything else is undefined. */
export function parseExitCode(text: string | undefined): number | undefined {
    if (text === undefined || !/^-?\d{1,10}$/.test(text.trim())) {
        return undefined;
    }
    return parseInt(text.trim(), 10);
}

/**
 * Payload of `OSC 133 ; <payload> ST` (FinalTerm / iTerm2 semantic prompts). Theia's own
 * `prompt_started` / `command_started;<hex>` payloads are not ours and yield undefined.
 */
export function parseOsc133(payload: string): ShellIntegrationEvent | undefined {
    const [code, ...args] = payload.split(';');
    switch (code) {
        case 'A': return { kind: 'promptStart' };
        case 'B': return { kind: 'promptEnd' };
        case 'C': return { kind: 'commandExecuted' };
        case 'D': return { kind: 'commandFinished', exitCode: parseExitCode(args[0]) };
        default: return undefined;
    }
}

/**
 * Unescapes a value of VS Code's `OSC 633` sequences: `\\` is a backslash and `\xAB` a character
 * code (used for `;`, control characters and non-ASCII bytes the scripts chose to escape).
 */
export function unescapeOsc633Value(value: string): string {
    return value.replace(/\\(\\|x([0-9a-fA-F]{2}))/g, (_match, escaped: string, hex: string | undefined) =>
        hex !== undefined ? String.fromCharCode(parseInt(hex, 16)) : escaped);
}

/** Payload of `OSC 633 ; <payload> ST` (VS Code shell integration: A-D like 133, E = command line, P;Cwd=). */
export function parseOsc633(payload: string): ShellIntegrationEvent | undefined {
    const separator = payload.indexOf(';');
    const code = separator < 0 ? payload : payload.slice(0, separator);
    const rest = separator < 0 ? '' : payload.slice(separator + 1);
    switch (code) {
        case 'A': case 'B': case 'C': case 'D':
            return parseOsc133(payload);
        case 'E': {
            // `E;<escaped command line>[;<nonce>]`: a literal ';' only separates the nonce.
            const nonceAt = rest.indexOf(';');
            return { kind: 'commandLine', command: unescapeOsc633Value(nonceAt < 0 ? rest : rest.slice(0, nonceAt)) };
        }
        case 'P': {
            const property = /^Cwd=(.*)$/s.exec(rest);
            return property ? { kind: 'cwd', path: unescapeOsc633Value(property[1]) } : undefined;
        }
        default:
            return undefined;
    }
}

/**
 * Payload of `OSC 7 ; file://<host>/<path> ST` → the absolute path (percent-decoded). Windows paths
 * (`/C:/x`) lose the leading slash.
 */
export function parseOsc7(payload: string): ShellIntegrationEvent | undefined {
    const match = /^file:\/\/[^/]*(\/.*)$/.exec(payload.trim());
    if (!match) {
        return undefined;
    }
    let path: string;
    try {
        path = decodeURIComponent(match[1]);
    } catch {
        path = match[1];
    }
    if (/^\/[A-Za-z]:([/\\]|$)/.test(path)) {
        path = path.slice(1);
    }
    return { kind: 'cwd', path };
}

export interface CommandTrackerOptions {
    /** Older commands are dropped (and their refs disposed) above this many. */
    readonly maxCommands?: number;
}

/**
 * Commands of one terminal buffer. Feed it the shell-integration events with refs created at the
 * cursor; ask it where commands are and what the last output was.
 *
 * To keep the number of live markers low (xterm walks all of them on every trimmed line), only the
 * prompt ref is kept for older commands; output / end refs are kept for the last finished command
 * (what "copy last output" needs) and the running one.
 */
export class CommandTracker<R extends LineRef> {
    protected readonly maxCommands: number;
    protected readonly list: TrackedCommand<R>[] = [];
    /** Prompt shown, command not executed yet. */
    protected pending: TrackedCommand<R> | undefined;
    /** Command executed (133;C seen), not finished yet. */
    protected running: TrackedCommand<R> | undefined;
    protected nextId = 1;

    constructor(options: CommandTrackerOptions = {}) {
        this.maxCommands = Math.max(1, options.maxCommands ?? 300);
    }

    /** Live commands (with a prompt still in the buffer), oldest first. */
    get commands(): readonly TrackedCommand<R>[] {
        this.prune();
        return this.list;
    }

    /** The prompt waiting for input, if any. */
    get pendingCommand(): TrackedCommand<R> | undefined {
        return this.pending;
    }

    get runningCommand(): TrackedCommand<R> | undefined {
        return this.running;
    }

    /** OSC 133;A. A prompt without an executed command before it is dropped (empty Enter, Ctrl+C). */
    promptStart(ref: R): TrackedCommand<R> {
        if (this.running) {
            // The shell never reported the end (e.g. it was killed): close the command here.
            this.closeRunning(undefined, undefined);
        }
        if (this.pending) {
            this.drop(this.pending);
        }
        const command: TrackedCommand<R> = { id: this.nextId++, prompt: ref, finished: false };
        this.pending = command;
        this.list.push(command);
        this.enforceLimit();
        return command;
    }

    /** OSC 633;E: the command line of the prompt being executed. */
    commandLine(text: string): void {
        const target = this.pending ?? this.running;
        if (target) {
            target.command = text;
        }
    }

    /**
     * OSC 133;C. Without a pending prompt (the A was missed, e.g. the handlers attached late) the
     * command is anchored at `fallbackPrompt`, or at the output ref if none is given.
     */
    outputStart(position: BufferPosition<R>, fallbackPrompt?: R): TrackedCommand<R> {
        if (this.running) {
            this.closeRunning(undefined, undefined);
        }
        let command = this.pending;
        if (!command) {
            command = { id: this.nextId++, prompt: fallbackPrompt ?? position.ref, finished: false };
            this.list.push(command);
            this.enforceLimit();
        }
        this.pending = undefined;
        command.output = position;
        this.running = command;
        return command;
    }

    /**
     * OSC 133;D. Returns the finished command, or undefined when nothing ran (the prompt is then
     * dropped; the end ref is disposed).
     */
    finish(position: BufferPosition<R>, exitCode: number | undefined): TrackedCommand<R> | undefined {
        if (!this.running) {
            if (this.pending) {
                this.drop(this.pending);
                this.pending = undefined;
            }
            position.ref.dispose();
            return undefined;
        }
        return this.closeRunning(position, exitCode);
    }

    /** The last command that finished and whose output range is still in the buffer. */
    lastFinished(): TrackedCommand<R> | undefined {
        this.prune();
        for (let i = this.list.length - 1; i >= 0; i--) {
            const command = this.list[i];
            if (command.finished) {
                return command.output && command.end && !command.output.ref.isDisposed && !command.end.ref.isDisposed ? command : undefined;
            }
        }
        return undefined;
    }

    /** Prompt line of the closest command above `line` (e.g. the viewport top), if any. */
    previous(line: number): number | undefined {
        const commands = this.commands;
        for (let i = commands.length - 1; i >= 0; i--) {
            const promptLine = commands[i].prompt.line;
            if (promptLine < line) {
                return promptLine;
            }
        }
        return undefined;
    }

    /** Prompt line of the closest command below `line`, if any (the pending prompt counts). */
    next(line: number): number | undefined {
        for (const command of this.commands) {
            const promptLine = command.prompt.line;
            if (promptLine > line) {
                return promptLine;
            }
        }
        return undefined;
    }

    /**
     * Whether `line` is a prompt / command-line row of a known command, i.e. in [prompt, output start)
     * (or at / after the prompt of the pending command). Looks only at commands whose prompt is at or
     * above `line`, newest first, so checking recent lines is O(1).
     */
    isPromptLine(line: number): boolean {
        for (let i = this.list.length - 1; i >= 0; i--) {
            const command = this.list[i];
            if (command.prompt.isDisposed) {
                continue;
            }
            const promptLine = command.prompt.line;
            if (promptLine > line) {
                continue;
            }
            if (command === this.pending) {
                return true;
            }
            const output = command.output;
            if (!output || output.ref.isDisposed) {
                return promptLine === line;
            }
            return line < output.ref.line || (line === output.ref.line && output.col > 0);
        }
        return false;
    }

    /** Forgets everything and disposes all refs. */
    dispose(): void {
        for (const command of this.list) {
            this.releaseRefs(command, true);
        }
        this.list.length = 0;
        this.pending = undefined;
        this.running = undefined;
    }

    protected closeRunning(position: BufferPosition<R> | undefined, exitCode: number | undefined): TrackedCommand<R> {
        const command = this.running!;
        this.running = undefined;
        command.end = position;
        command.exitCode = exitCode;
        command.finished = true;
        // Only the last finished command keeps its output range.
        for (const other of this.list) {
            if (other !== command && other.finished && (other.output || other.end)) {
                this.releaseRefs(other, false);
            }
        }
        return command;
    }

    protected drop(command: TrackedCommand<R>): void {
        const index = this.list.indexOf(command);
        if (index >= 0) {
            this.list.splice(index, 1);
        }
        this.releaseRefs(command, true);
    }

    protected releaseRefs(command: TrackedCommand<R>, includingPrompt: boolean): void {
        const refs = new Set<R>();
        if (command.output) {
            refs.add(command.output.ref);
        }
        if (command.end) {
            refs.add(command.end.ref);
        }
        command.output = undefined;
        command.end = undefined;
        if (includingPrompt) {
            refs.add(command.prompt);
        } else {
            refs.delete(command.prompt);
        }
        for (const ref of refs) {
            if (!ref.isDisposed) {
                ref.dispose();
            }
        }
    }

    protected enforceLimit(): void {
        while (this.list.length > this.maxCommands) {
            const oldest = this.list[0];
            if (oldest === this.pending || oldest === this.running) {
                break;
            }
            this.drop(oldest);
        }
    }

    /** Drops commands whose prompt line left the buffer (trimmed scrollback, cleared screen). */
    protected prune(): void {
        for (let i = this.list.length - 1; i >= 0; i--) {
            const command = this.list[i];
            if (command.prompt.isDisposed && command !== this.pending && command !== this.running) {
                this.list.splice(i, 1);
                this.releaseRefs(command, false);
            }
        }
    }
}

/** One row of a terminal buffer (structurally compatible with xterm's buffer line + translate). */
export interface BufferRowText {
    /** Full row text, not trimmed. */
    readonly text: string;
    /** The row continues the previous one (soft wrap). */
    readonly isWrapped: boolean;
}

/**
 * Text between two buffer positions: from `start` (inclusive) to `end` (exclusive column on the end
 * row). Soft-wrapped rows are joined without a newline, trailing spaces of each logical line are
 * removed, and leading / trailing empty lines are dropped.
 */
export function extractBufferText(
    readRow: (line: number) => BufferRowText | undefined,
    start: { readonly line: number; readonly col: number },
    end: { readonly line: number; readonly col: number }
): string {
    if (end.line < start.line || (end.line === start.line && end.col <= start.col)) {
        return '';
    }
    const logicalLines: string[] = [];
    let current: string | undefined;
    for (let line = start.line; line <= end.line; line++) {
        const row = readRow(line);
        if (!row) {
            continue;
        }
        let text = row.text;
        if (line === end.line) {
            text = text.slice(0, end.col);
        }
        if (line === start.line) {
            text = text.slice(start.col);
        }
        if (current !== undefined && row.isWrapped && line !== start.line) {
            current += text;
        } else {
            if (current !== undefined) {
                logicalLines.push(current);
            }
            current = text;
        }
    }
    if (current !== undefined) {
        logicalLines.push(current);
    }
    const trimmed = logicalLines.map(text => text.replace(/\s+$/, ''));
    let first = 0;
    let last = trimmed.length - 1;
    while (first <= last && trimmed[first] === '') {
        first++;
    }
    while (last >= first && trimmed[last] === '') {
        last--;
    }
    return trimmed.slice(first, last + 1).join('\n');
}
