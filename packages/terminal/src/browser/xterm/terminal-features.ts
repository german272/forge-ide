/**
 * Per-terminal features, loaded lazily with the first terminal: shell-integration command marks
 * (gutter + overview ruler coloured by exit code), command navigation, "copy last output", error
 * line highlighting and dropping files / folders into the terminal.
 *
 * All per-output work is incremental: OSC handlers run once per sequence, and error scanning looks
 * only at lines written since the previous scan (coalesced, at most every SCAN_DELAY_MS).
 */
import type { IBufferLine, IDecoration, IDecorationOptions, IDisposable, IMarker, Terminal } from 'xterm';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import URI from '@theia/core/lib/common/uri';
import { FileUri } from '@theia/core/lib/common/file-uri';
import type { TerminalWidgetImpl } from '@theia/terminal/lib/browser/terminal-widget-impl';
import {
    BufferPosition, CommandTracker, ShellIntegrationEvent, TrackedCommand, extractBufferText, parseOsc133, parseOsc633, parseOsc7
} from '../../common/command-markers.js';
import { isErrorLine } from '../../common/error-patterns.js';
import { CommandOutput, TerminalFeatureContext, TerminalFeatureHandle } from './xterm-feature-api.js';

/** Error scan runs this long after the last write (coalesces bursts of output). */
const SCAN_DELAY_MS = 60;
/** At most this many new lines are scanned per pass (a flood of output scrolls past unscanned). */
const MAX_SCAN_LINES = 2000;
/** Highlighted error lines kept at once (oldest are dropped). */
const MAX_ERROR_DECORATIONS = 200;
/** A logical (soft-wrapped) line is tested on at most this many rows. */
const MAX_WRAPPED_ROWS = 8;
const MAX_COMMANDS = 300;
const FLASH_MS = 700;

const TREE_DRAG_MIME = 'application/vnd.forge.tree-paths';
const EDITOR_DRAG_MIME = 'theia-editor-dnd';

const CLASS_COMMAND_MARK = 'forge-terminal-command-mark';
const CLASS_ERROR_LINE = 'forge-terminal-error-line';
const CLASS_FLASH = 'forge-terminal-command-flash';
const CLASS_DROP_TARGET = 'forge-terminal-drop-target';

export function createTerminalFeatures(widget: TerminalWidgetImpl, context: TerminalFeatureContext): TerminalFeatureHandle {
    return new TerminalFeatures(widget, context);
}

class TerminalFeatures implements TerminalFeatureHandle {
    protected readonly term: Terminal;
    protected readonly tracker = new CommandTracker<IMarker>({ maxCommands: MAX_COMMANDS });
    protected readonly disposables: IDisposable[] = [];
    protected readonly errorDecorations: IDecoration[] = [];
    protected currentCwd: string | undefined;
    /** First line not scanned for errors yet (follows buffer trimming). */
    protected scanFrom: IMarker | undefined;
    protected scanTimer: ReturnType<typeof setTimeout> | undefined;
    protected scannedOnce = false;
    protected disposed = false;

    constructor(protected readonly widget: TerminalWidgetImpl, protected readonly context: TerminalFeatureContext) {
        this.term = widget.getTerminal();
        const rulerWidth = overviewRulerWidth();
        if (rulerWidth > 0 && !this.term.options.overviewRulerWidth) {
            this.term.options.overviewRulerWidth = rulerWidth;
        }
        this.disposables.push(this.term.onWriteParsed(() => this.scheduleScan()));
        this.listenForDrops();
        // Catch up with what was written before the features attached (replayed output).
        this.scheduleScan();
    }

    get cwd(): string | undefined {
        return this.currentCwd;
    }

    // ------------------------------------------------------------------ shell integration

    handleOsc(ident: number, data: string, at?: { readonly marker: IMarker; readonly col: number }): void {
        const event = ident === 133 ? parseOsc133(data) : ident === 633 ? parseOsc633(data) : ident === 7 ? parseOsc7(data) : undefined;
        const used = event !== undefined && !this.disposed && this.apply(event, at);
        if (!used && at && !at.marker.isDisposed) {
            at.marker.dispose();
        }
    }

    /** Applies one event; returns whether `at.marker` was kept. */
    protected apply(event: ShellIntegrationEvent, at: { readonly marker: IMarker; readonly col: number } | undefined): boolean {
        switch (event.kind) {
            case 'cwd':
                this.currentCwd = event.path;
                return false;
            case 'commandLine':
                this.tracker.commandLine(event.command);
                return false;
            case 'promptEnd':
                return false;
            default:
                break;
        }
        const position = at ? { ref: at.marker, col: at.col } : this.cursorPosition();
        if (!position) {
            return false;
        }
        switch (event.kind) {
            case 'promptStart':
                this.tracker.promptStart(position.ref);
                return true;
            case 'commandExecuted': {
                // Missed prompt (live event): anchor the command at the row above (the command line).
                const fallback = this.tracker.pendingCommand || at ? undefined : this.markerAt(-1);
                this.tracker.outputStart(position, fallback);
                return true;
            }
            case 'commandFinished': {
                const finished = this.tracker.finish(position, event.exitCode);
                if (finished) {
                    this.decorateCommand(finished);
                }
                return finished !== undefined;
            }
        }
    }

    protected cursorPosition(): BufferPosition<IMarker> | undefined {
        const marker = this.markerAt(0);
        return marker ? { ref: marker, col: this.term.buffer.active.cursorX } : undefined;
    }

    /** Marker relative to the cursor row; only on the normal buffer (prompts never live on the alternate one). */
    protected markerAt(offset: number): IMarker | undefined {
        const buffer = this.term.buffer.active;
        if (buffer.type !== 'normal' || buffer.baseY + buffer.cursorY + offset < 0) {
            return undefined;
        }
        return this.term.registerMarker(offset);
    }

    protected decorateCommand(command: TrackedCommand<IMarker>): void {
        const colors = this.context.colors();
        const exitCode = command.exitCode;
        const state = exitCode === undefined ? 'unknown' : exitCode === 0 ? 'success' : 'error';
        const color = state === 'success' ? colors.success : state === 'error' ? colors.error : undefined;
        const decoration = this.registerDecoration({
            marker: command.prompt,
            width: 1,
            layer: 'top',
            overviewRulerOptions: color ? { color, position: 'full' } : undefined
        });
        decoration?.onRender(element => {
            if (!element.classList.contains(CLASS_COMMAND_MARK)) {
                element.classList.add(CLASS_COMMAND_MARK, `forge-${state}`);
            }
        });
    }

    protected registerDecoration(options: IDecorationOptions): IDecoration | undefined {
        if (options.marker.isDisposed || this.term.buffer.active.type !== 'normal') {
            return undefined;
        }
        // Decorations are a proposed API in xterm 5.3; Theia toggles the flag with its command
        // history preference (off), so it is set right before each use.
        if (!this.term.options.allowProposedApi) {
            this.term.options.allowProposedApi = true;
        }
        return this.term.registerDecoration(options);
    }

    scrollToPreviousCommand(): boolean {
        const buffer = this.term.buffer.active;
        if (buffer.type !== 'normal') {
            return false;
        }
        // At the bottom the reference is the current prompt (or the cursor), so the last command comes first.
        const pending = this.tracker.pendingCommand;
        const bottomReference = pending && !pending.prompt.isDisposed ? pending.prompt.line : buffer.baseY + buffer.cursorY;
        const reference = buffer.viewportY >= buffer.baseY ? bottomReference : buffer.viewportY;
        const line = this.tracker.previous(reference);
        if (line === undefined) {
            return false;
        }
        this.revealLine(line);
        return true;
    }

    scrollToNextCommand(): boolean {
        const buffer = this.term.buffer.active;
        if (buffer.type !== 'normal') {
            return false;
        }
        const line = this.tracker.next(buffer.viewportY);
        if (line === undefined) {
            this.term.scrollToBottom();
            return false;
        }
        this.revealLine(line);
        return true;
    }

    protected revealLine(line: number): void {
        this.term.scrollToLine(line);
        const marker = this.markerAt(line - (this.term.buffer.active.baseY + this.term.buffer.active.cursorY));
        if (!marker) {
            return;
        }
        const decoration = this.registerDecoration({ marker, width: this.term.cols, layer: 'top' });
        if (!decoration) {
            marker.dispose();
            return;
        }
        decoration.onRender(element => element.classList.add(CLASS_FLASH));
        setTimeout(() => {
            decoration.dispose();
            marker.dispose();
        }, FLASH_MS);
    }

    lastCommandOutput(): CommandOutput | undefined {
        const command = this.tracker.lastFinished();
        if (!command || !command.output || !command.end) {
            return undefined;
        }
        const buffer = this.term.buffer.normal;
        const text = extractBufferText(
            line => {
                const row = buffer.getLine(line);
                return row ? { text: row.translateToString(false), isWrapped: row.isWrapped } : undefined;
            },
            positionOf(command.output),
            positionOf(command.end)
        );
        return { command: command.command, exitCode: command.exitCode, text };
    }

    // ------------------------------------------------------------------ error lines

    protected scheduleScan(): void {
        if (this.scanTimer === undefined && !this.disposed) {
            this.scanTimer = setTimeout(() => {
                this.scanTimer = undefined;
                this.scanNewLines();
            }, SCAN_DELAY_MS);
        }
    }

    /** Tests the lines completed since the last pass; the cursor row is left for the next pass. */
    protected scanNewLines(): void {
        const buffer = this.term.buffer.active;
        if (this.disposed || buffer.type !== 'normal') {
            return;
        }
        const cursorLine = buffer.baseY + buffer.cursorY;
        // Lost the anchor (screen cleared, or trimmed by a flood): rows above the viewport were scanned already.
        let line = this.scanFrom && !this.scanFrom.isDisposed ? this.scanFrom.line : this.scannedOnce ? buffer.baseY : 0;
        line = Math.max(line, cursorLine - MAX_SCAN_LINES);
        this.scannedOnce = true;
        while (line < cursorLine) {
            const row = buffer.getLine(line);
            if (!row) {
                break;
            }
            if (row.isWrapped) {
                line++;
                continue;
            }
            let text = row.translateToString(true);
            let rows = 1;
            let next: IBufferLine | undefined;
            while (rows < MAX_WRAPPED_ROWS && (next = buffer.getLine(line + rows)) && next.isWrapped) {
                text += next.translateToString(true);
                rows++;
            }
            if (line + rows > cursorLine) {
                // The logical line continues on the cursor row: not complete yet.
                break;
            }
            if (!this.tracker.isPromptLine(line) && isErrorLine(text)) {
                this.decorateErrorLine(line - cursorLine, rows);
            }
            line += rows;
        }
        this.scanFrom?.dispose();
        this.scanFrom = this.markerAt(line - cursorLine);
    }

    protected decorateErrorLine(offset: number, rows: number): void {
        const marker = this.markerAt(offset);
        if (!marker) {
            return;
        }
        const decoration = this.registerDecoration({ marker, width: this.term.cols, height: rows, layer: 'top' });
        if (!decoration) {
            marker.dispose();
            return;
        }
        decoration.onRender(element => element.classList.add(CLASS_ERROR_LINE));
        decoration.onDispose(() => marker.dispose());
        this.errorDecorations.push(decoration);
        if (this.errorDecorations.length > MAX_ERROR_DECORATIONS) {
            this.errorDecorations.shift()!.dispose();
        }
    }

    // ------------------------------------------------------------------ drag and drop

    protected listenForDrops(): void {
        const node = this.widget.node;
        const listen = <K extends keyof HTMLElementEventMap>(type: K, listener: (event: HTMLElementEventMap[K]) => void) => {
            node.addEventListener(type, listener, true);
            this.disposables.push({ dispose: () => node.removeEventListener(type, listener, true) });
        };
        listen('dragover', event => {
            if (event.dataTransfer && isPathDrag(event.dataTransfer)) {
                event.preventDefault();
                event.stopPropagation();
                event.dataTransfer.dropEffect = 'copy';
                node.classList.add(CLASS_DROP_TARGET);
            }
        });
        listen('dragleave', event => {
            if (!(event.relatedTarget instanceof Node) || !node.contains(event.relatedTarget)) {
                node.classList.remove(CLASS_DROP_TARGET);
            }
        });
        listen('drop', event => {
            node.classList.remove(CLASS_DROP_TARGET);
            const paths = event.dataTransfer ? droppedPaths(event.dataTransfer) : [];
            if (paths.length === 0) {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            const text = paths.map(path => this.context.quotePath(path)).join(' ') + ' ';
            this.widget.sendText(text);
            this.term.focus();
        });
    }

    // ------------------------------------------------------------------ lifecycle

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        if (this.scanTimer !== undefined) {
            clearTimeout(this.scanTimer);
        }
        this.disposables.forEach(disposable => disposable.dispose());
        this.errorDecorations.forEach(decoration => decoration.dispose());
        this.errorDecorations.length = 0;
        this.scanFrom?.dispose();
        this.tracker.dispose();
        this.widget.node.classList.remove(CLASS_DROP_TARGET);
    }
}

function positionOf(position: BufferPosition<IMarker>): { line: number; col: number } {
    return { line: position.ref.line, col: position.col };
}

/** Overview ruler width: two spacing units of the theme (read once). */
let rulerWidthCache: number | undefined;
function overviewRulerWidth(): number {
    if (rulerWidthCache === undefined) {
        const space = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--forge-space'));
        rulerWidthCache = Number.isFinite(space) && space > 0 ? Math.round(space * 2) : 0;
    }
    return rulerWidthCache;
}

function isPathDrag(dataTransfer: DataTransfer): boolean {
    const types = Array.from(dataTransfer.types);
    return types.includes('Files') || types.includes(TREE_DRAG_MIME) || types.includes(EDITOR_DRAG_MIME) || types.includes('text/uri-list');
}

/** File system paths of a drop: project tree / editor tabs (Theia URIs), OS files, `file://` URI lists. */
function droppedPaths(dataTransfer: DataTransfer): string[] {
    const fromUris = (uris: readonly URI[]) => uris.filter(uri => uri.scheme === 'file').map(uri => FileUri.fsPath(uri));
    const editorUris = fromUris(ApplicationShell.getDraggedEditorUris(dataTransfer));
    if (editorUris.length > 0) {
        return editorUris;
    }
    if (Array.from(dataTransfer.types).includes(TREE_DRAG_MIME)) {
        const text = dataTransfer.getData('text/plain');
        const paths = text.split('\n').map(line => line.trim()).filter(line => line.length > 0);
        if (paths.length > 0) {
            return paths;
        }
    }
    const files = Array.from(dataTransfer.files);
    if (files.length > 0) {
        const paths = files.map(fileSystemPath).filter((path): path is string => !!path);
        if (paths.length > 0) {
            return paths;
        }
    }
    const uriList = dataTransfer.getData('text/uri-list');
    if (uriList) {
        return fromUris(uriList.split(/\r?\n/).filter(line => line.startsWith('file:')).map(line => new URI(line)));
    }
    return [];
}

/** Path of an OS file dropped into the window (Electron: webUtils through Theia's preload). */
function fileSystemPath(file: File): string | undefined {
    const electron = (window as unknown as { readonly electronTheiaCore?: { getPathForFile?(file: File): string } }).electronTheiaCore;
    if (electron?.getPathForFile) {
        try {
            const path = electron.getPathForFile(file);
            if (path) {
                return path;
            }
        } catch {
            // fall through to the legacy property
        }
    }
    const legacy = (file as File & { readonly path?: unknown }).path;
    return typeof legacy === 'string' && legacy.length > 0 ? legacy : undefined;
}
