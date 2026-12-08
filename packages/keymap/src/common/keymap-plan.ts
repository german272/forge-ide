import { toPhysicalKeybinding } from './key-chord.js';
import { conflictPolicyOf, ConflictPolicy, KeymapArg, KeymapEntry, KeymapPlatform, triggerOf } from './keymap-model.js';

/** Theia's pseudo command that lets a key reach the focused widget (e.g. the shell in the terminal). */
export const PASSTHROUGH_COMMAND = 'passthrough';

/** The command an entry runs right now, or undefined if neither it nor its fallback is registered. */
export function resolveEntryCommand(entry: KeymapEntry, hasCommand: (id: string) => boolean): string | undefined {
    if (hasCommand(entry.command)) {
        return entry.command;
    }
    if (entry.fallbackCommand !== undefined && hasCommand(entry.fallbackCommand)) {
        return entry.fallbackCommand;
    }
    return undefined;
}

export interface PlannedKeybinding {
    readonly entry: KeymapEntry;
    readonly command: string;
    /** What gets registered: printable keys as physical scan codes, see toPhysicalKeybinding. */
    readonly keybinding: string;
    /** The keys as written in the table (logical characters). */
    readonly authoredKeybinding: string;
    readonly when?: string;
    readonly args?: KeymapArg;
}

/** Keybindings to register now: `chord` entries whose command (or fallback) exists. */
export function planKeybindings(
    entries: readonly KeymapEntry[], platform: KeymapPlatform, hasCommand: (id: string) => boolean
): PlannedKeybinding[] {
    const planned: PlannedKeybinding[] = [];
    for (const entry of entries) {
        if (triggerOf(entry) !== 'chord') {
            continue;
        }
        const command = resolveEntryCommand(entry, hasCommand);
        if (command === undefined) {
            continue;
        }
        const authoredKeybinding = entry.keys[platform];
        planned.push({
            entry, command, authoredKeybinding,
            keybinding: toPhysicalKeybinding(authoredKeybinding, platform),
            when: entry.when,
            args: entry.args
        });
    }
    return planned;
}

/**
 * Chords of `replace` entries. Each gets a lowest-priority no-op binding: when the entry's
 * command is disabled (e.g. Navigate Back with an empty history) the key must do nothing,
 * not fall through to Monaco's own default for that chord (⌘[ would outdent lines).
 */
export function swallowedKeybindings(planned: readonly PlannedKeybinding[]): string[] {
    const keybindings = planned.filter(p => conflictPolicyOf(p.entry) === 'replace').map(p => p.keybinding);
    return [...new Set(keybindings)];
}

/** Identity of a plan, to tell whether newly registered commands change what must be bound. */
export function planSignature(planned: readonly PlannedKeybinding[]): string {
    return planned.map(p => `${p.entry.id}=${p.command}`).join('|');
}

export interface ChordClaim {
    readonly command: string;
    readonly conflicts: ConflictPolicy;
    readonly winsInTerminal: boolean;
}

/**
 * Groups planned bindings by their resolved chords.
 * `chordOf` maps a keybinding string to the identity Theia matches on (layout-resolved);
 * it returns undefined for keybindings that cannot be resolved. Each planned binding claims both
 * its physical chord and the logical resolution of its authored keys, because defaults authored
 * as characters (`ctrlcmd+shift+o`) resolve to the latter (`meta+o@shift`).
 */
export function buildClaims(
    planned: readonly PlannedKeybinding[], chordOf: (keybinding: string) => string | undefined
): Map<string, ChordClaim[]> {
    const claims = new Map<string, ChordClaim[]>();
    for (const p of planned) {
        const claim: ChordClaim = { command: p.command, conflicts: conflictPolicyOf(p.entry), winsInTerminal: !!p.entry.winsInTerminal };
        const chords = new Set([chordOf(p.keybinding), chordOf(p.authoredKeybinding)]);
        for (const chord of chords) {
            if (chord === undefined) {
                continue;
            }
            const list = claims.get(chord);
            if (list) {
                list.push(claim);
            } else {
                claims.set(chord, [claim]);
            }
        }
    }
    return claims;
}

/** A default (non-Forge) binding as seen by the conflict check. */
export interface ExistingBinding {
    readonly command: string;
    readonly when?: string;
    /** Resolved chord, undefined if Theia could not resolve it. */
    readonly chord: string | undefined;
}

/**
 * Whether a default binding must be removed while the WebStorm keymap is active:
 * its chord is claimed by a `replace` entry with a different command. Removal entries
 * (`-command`) are never touched, and terminal passthroughs survive unless the claim
 * must also work inside the terminal.
 */
export function shouldShadow(existing: ExistingBinding, claims: ReadonlyMap<string, readonly ChordClaim[]>): boolean {
    if (existing.chord === undefined || existing.command.startsWith('-')) {
        return false;
    }
    const chordClaims = claims.get(existing.chord);
    if (!chordClaims) {
        return false;
    }
    return chordClaims.some(claim => {
        if (claim.conflicts !== 'replace' || claim.command === existing.command) {
            return false;
        }
        if (existing.command === PASSTHROUGH_COMMAND) {
            return claim.winsInTerminal;
        }
        return true;
    });
}
