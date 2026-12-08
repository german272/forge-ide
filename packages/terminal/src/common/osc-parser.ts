/**
 * Streaming parser of the shell integration sequences in terminal output (pure, no Theia imports).
 *
 * Understood sequences (terminated by BEL or ST = ESC \):
 * - `OSC 133 ; A` prompt start, `OSC 133 ; B` prompt end (input starts),
 *   `OSC 133 ; C` command executed, `OSC 133 ; D [; <exit code>]` command finished (FinalTerm);
 * - `OSC 633 ; A|B|C|D` (same as 133), `OSC 633 ; E ; <escaped command line>` and
 *   `OSC 633 ; P ; Cwd=<path>` (VS Code);
 * - `OSC 7 ; file://<host><path>` current directory; `OSC 1337 ; CurrentDir=<path>` (iTerm2).
 *
 * Output chunks may split a sequence anywhere: the parser keeps its state between `feed` calls.
 * Everything else in the output is skipped quickly (only ESC characters are inspected).
 */

export type ParsedShellEvent =
    | { readonly kind: 'prompt' }
    | { readonly kind: 'commandStarted'; readonly command: string }
    | { readonly kind: 'commandFinished'; readonly exitCode: number | undefined }
    | { readonly kind: 'cwd'; readonly cwd: string };

/** Longest OSC payload that is kept; longer ones are skipped (they are not ours: images, clipboard…). */
const MAX_PAYLOAD = 16 * 1024;

const ESC = '\x1b';
const BEL = '\x07';
const CAN = '\x18';
const SUB = '\x1a';

const enum State {
    Text,
    Escape,
    Osc,
    OscEscape
}

export class OscParser {

    protected state = State.Text;
    protected payload = '';
    protected overflow = false;

    /** At a prompt (A or B seen since the last C / D): repeated prompt marks (prompt redraws) are not reported. */
    protected atPrompt = false;
    /** Between C and D. */
    protected running = false;
    /** Command line from `633;E`, reported with the next C. */
    protected pendingCommand: string | undefined;
    protected lastCwd: string | undefined;

    /** Parses the next chunk of output and returns the events it completes. */
    feed(chunk: string): ParsedShellEvent[] {
        const events: ParsedShellEvent[] = [];
        const length = chunk.length;
        let index = 0;
        while (index < length) {
            switch (this.state) {
                case State.Text: {
                    const escape = chunk.indexOf(ESC, index);
                    if (escape < 0) {
                        return events;
                    }
                    this.state = State.Escape;
                    index = escape + 1;
                    break;
                }
                case State.Escape: {
                    const char = chunk[index];
                    if (char === ']') {
                        this.state = State.Osc;
                        this.payload = '';
                        this.overflow = false;
                        index++;
                    } else if (char === ESC) {
                        index++;
                    } else {
                        this.state = State.Text;
                        index++;
                    }
                    break;
                }
                case State.Osc: {
                    let end = index;
                    while (end < length) {
                        const char = chunk[end];
                        if (char === BEL || char === ESC || char === CAN || char === SUB) {
                            break;
                        }
                        end++;
                    }
                    this.append(chunk, index, end);
                    if (end === length) {
                        return events;
                    }
                    const terminator = chunk[end];
                    index = end + 1;
                    if (terminator === BEL) {
                        this.state = State.Text;
                        this.dispatch(events);
                    } else if (terminator === ESC) {
                        this.state = State.OscEscape;
                    } else {
                        // CAN / SUB cancel the sequence.
                        this.state = State.Text;
                    }
                    break;
                }
                case State.OscEscape: {
                    if (chunk[index] === '\\') {
                        this.state = State.Text;
                        index++;
                        this.dispatch(events);
                    } else {
                        // ESC not followed by '\' aborts the OSC and starts a new escape sequence.
                        this.state = State.Escape;
                    }
                    break;
                }
            }
        }
        return events;
    }

    /** Resets the sequence state (e.g. after the process restarts). Keeps nothing from previous output. */
    reset(): void {
        this.state = State.Text;
        this.payload = '';
        this.overflow = false;
        this.atPrompt = false;
        this.running = false;
        this.pendingCommand = undefined;
        this.lastCwd = undefined;
    }

    protected append(chunk: string, start: number, end: number): void {
        if (this.overflow || start === end) {
            return;
        }
        if (this.payload.length + (end - start) > MAX_PAYLOAD) {
            this.overflow = true;
            this.payload = '';
            return;
        }
        this.payload += chunk.substring(start, end);
    }

    protected dispatch(events: ParsedShellEvent[]): void {
        if (this.overflow) {
            return;
        }
        const payload = this.payload;
        this.payload = '';
        const separator = payload.indexOf(';');
        if (separator < 0) {
            return;
        }
        const ident = payload.substring(0, separator);
        const rest = payload.substring(separator + 1);
        switch (ident) {
            case '133':
                this.handleMark(rest, false, events);
                break;
            case '633':
                this.handleMark(rest, true, events);
                break;
            case '7':
                this.handleCwd(parseFileUrl(rest), events);
                break;
            case '1337':
                if (rest.startsWith('CurrentDir=')) {
                    this.handleCwd(rest.substring('CurrentDir='.length), events);
                }
                break;
        }
    }

    protected handleMark(rest: string, vscode: boolean, events: ParsedShellEvent[]): void {
        const kind = rest.charAt(0);
        if (rest.length > 1 && rest.charAt(1) !== ';') {
            return;
        }
        const argument = rest.length > 2 ? rest.substring(2) : '';
        switch (kind) {
            case 'A':
            case 'B':
                if (!this.atPrompt) {
                    this.atPrompt = true;
                    events.push({ kind: 'prompt' });
                }
                break;
            case 'C':
                this.atPrompt = false;
                this.running = true;
                events.push({ kind: 'commandStarted', command: this.pendingCommand ?? '' });
                this.pendingCommand = undefined;
                break;
            case 'D':
                this.atPrompt = false;
                if (this.running) {
                    this.running = false;
                    events.push({ kind: 'commandFinished', exitCode: parseExitCode(argument) });
                }
                break;
            case 'E':
                if (vscode) {
                    // `E;<command line>[;<nonce>]`: the command line has `;` escaped as \x3b.
                    const nonce = argument.indexOf(';');
                    this.pendingCommand = unescapeValue(nonce < 0 ? argument : argument.substring(0, nonce));
                }
                break;
            case 'P':
                if (vscode && argument.startsWith('Cwd=')) {
                    this.handleCwd(unescapeValue(argument.substring('Cwd='.length)), events);
                }
                break;
        }
    }

    protected handleCwd(cwd: string | undefined, events: ParsedShellEvent[]): void {
        if (!cwd || cwd === this.lastCwd) {
            return;
        }
        this.lastCwd = cwd;
        events.push({ kind: 'cwd', cwd });
    }
}

function parseExitCode(text: string): number | undefined {
    const value = text.split(';', 1)[0].trim();
    if (!/^-?\d+$/.test(value)) {
        return undefined;
    }
    return Number(value);
}

/** Reverses the escaping of our scripts / VS Code: `\\` → `\`, `\xNN` → the character. */
export function unescapeValue(value: string): string {
    if (value.indexOf('\\') < 0) {
        return value;
    }
    let result = '';
    for (let index = 0; index < value.length; index++) {
        const char = value[index];
        if (char !== '\\') {
            result += char;
            continue;
        }
        const next = value[index + 1];
        if (next === '\\') {
            result += '\\';
            index++;
        } else if (next === 'x' && /^[0-9a-fA-F]{2}$/.test(value.substring(index + 2, index + 4))) {
            result += String.fromCharCode(parseInt(value.substring(index + 2, index + 4), 16));
            index += 3;
        } else {
            result += char;
        }
    }
    return result;
}

/** `file://host/path` (or `kitty-shell-cwd://host/path`) → the decoded path; Windows `/C:/x` → `C:/x`. */
export function parseFileUrl(url: string): string | undefined {
    const match = /^[a-z][a-z0-9+.-]*:\/\/[^/]*(\/.*)$/i.exec(url);
    if (!match) {
        return url.startsWith('/') ? url : undefined;
    }
    let path = match[1];
    try {
        path = decodeURIComponent(path);
    } catch {
        // A raw path with a lone `%`: keep it as is.
    }
    if (/^\/[A-Za-z]:([/\\]|$)/.test(path)) {
        path = path.substring(1);
    }
    return path;
}
