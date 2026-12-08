import type { IMarker } from 'xterm';

/** An OSC sequence that arrived before the (lazily loaded) features attached, with its cursor position. */
export interface QueuedOscEvent {
    readonly ident: number;
    readonly data: string;
    readonly marker: IMarker;
    readonly col: number;
}

export interface CommandOutput {
    readonly command?: string;
    readonly exitCode?: number;
    readonly text: string;
}

/** Colours the features need as strings (xterm draws the overview ruler on a canvas). */
export interface TerminalFeatureColors {
    readonly success?: string;
    readonly error?: string;
}

/** Per-terminal features (implemented in the lazily loaded terminal-features.ts). */
export interface TerminalFeatureHandle {
    /** Last cwd reported by the shell (OSC 7 / OSC 633;P;Cwd). */
    readonly cwd: string | undefined;
    /** Feeds an OSC sequence; `at` is the position captured when it arrived (queued events). */
    handleOsc(ident: number, data: string, at?: { readonly marker: IMarker; readonly col: number }): void;
    /** Scrolls to the previous / next command's prompt; false when there is none. */
    scrollToPreviousCommand(): boolean;
    scrollToNextCommand(): boolean;
    /** Output of the last finished command (shell integration), undefined when there is none. */
    lastCommandOutput(): CommandOutput | undefined;
    dispose(): void;
}

/** What the lazily loaded features get from the DI world. */
export interface TerminalFeatureContext {
    readonly colors: () => TerminalFeatureColors;
    /** Shell-quotes a dropped path for this terminal's shell. */
    readonly quotePath: (path: string) => string;
}

/** OSC identifiers our shell integration uses. */
export const SHELL_INTEGRATION_OSC = [133, 633, 7] as const;
