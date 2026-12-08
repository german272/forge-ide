/**
 * Types of the declarative keymap table. Pure data: no Theia imports, so the table and
 * everything derived from it can be unit-tested in plain Node.
 */

/** `default` covers Windows and Linux; `mac` follows the JetBrains "macOS" keymap. */
export type KeymapPlatform = 'default' | 'mac';

/**
 * How an entry is triggered:
 * - `chord`: an ordinary keybinding registered in Theia's KeybindingRegistry;
 * - `double-shift`: two Shift taps (Theia keybindings cannot express it), see DoubleShiftDetector;
 * - `unhandled-escape`: Escape that nobody else consumed (dialogs, popups, completion and the
 *   terminal keep their own Escape), handled by a bubble-phase listener.
 */
export type KeymapTrigger = 'chord' | 'double-shift' | 'unhandled-escape';

/**
 * What happens to Theia / VS Code default bindings on the same key chord:
 * - `replace`: they are removed (shadowed) while the WebStorm keymap is active;
 * - `layer`: they stay; the entry wins only where its `when` applies (it is registered later
 *   and usually uses a context key local to the focused widget, e.g. `terminalFocus`).
 */
export type ConflictPolicy = 'replace' | 'layer';

/** Command arguments are kept JSON-like so the table stays serializable. */
export type KeymapArg = string | number;

export interface KeymapEntry {
    /** Stable id, unique in the table. */
    readonly id: string;
    /** Action name as in the spec table (English). */
    readonly action: string;
    /** Command executed by the entry. May belong to a later stage and be missing for now. */
    readonly command: string;
    /** Used while `command` is not registered (e.g. a Theia command until the Forge one exists). */
    readonly fallbackCommand?: string;
    readonly args?: KeymapArg;
    /** Keys in Theia keybinding syntax (`ctrl`, `alt`, `shift`, `cmd`; chords separated by a space). */
    readonly keys: Readonly<Record<KeymapPlatform, string>>;
    /** Theia `when` clause. Entries with the same chord must differ in `when`. */
    readonly when?: string;
    /** Stage of docs/spec.md in which the command is expected to exist. Informational. */
    readonly stage: number;
    /** Defaults to `chord`. */
    readonly trigger?: KeymapTrigger;
    /** Defaults to `replace`. */
    readonly conflicts?: ConflictPolicy;
    /**
     * The terminal registers `passthrough` bindings so that Ctrl+letter / Alt+letter / Alt+digit reach
     * the shell. They are kept (JetBrains "Override IDE shortcuts" behaviour) unless this flag is set:
     * tool-window shortcuts must work from the terminal too.
     */
    readonly winsInTerminal?: boolean;
    readonly note?: string;
}

export function triggerOf(entry: KeymapEntry): KeymapTrigger {
    return entry.trigger ?? 'chord';
}

export function conflictPolicyOf(entry: KeymapEntry): ConflictPolicy {
    return entry.conflicts ?? 'replace';
}

/** Values of the `forge.keymap` preference. */
export type KeymapId = 'webstorm' | 'vscode';
