import { KeymapPlatform } from './keymap-model.js';

/**
 * Minimal, Theia-independent understanding of the keybinding syntax used in the table.
 * Theia does the real parsing at runtime; this is for table checks and documentation.
 */

const MODIFIER_ALIASES: Readonly<Record<string, string>> = {
    ctrl: 'ctrl', control: 'ctrl',
    alt: 'alt', option: 'alt',
    shift: 'shift',
    cmd: 'meta', command: 'meta', meta: 'meta'
};

/** Canonical modifier order of a normalized stroke. */
const MODIFIER_ORDER = ['ctrl', 'alt', 'shift', 'meta'] as const;
type Modifier = typeof MODIFIER_ORDER[number];

const KEY_ALIASES: Readonly<Record<string, string>> = { esc: 'escape', return: 'enter' };

const NAMED_KEYS = new Set([
    'escape', 'enter', 'tab', 'space', 'backspace', 'delete', 'insert', 'home', 'end', 'pageup', 'pagedown',
    'left', 'right', 'up', 'down',
    'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12'
]);

const SINGLE_CHAR_KEY = /^[a-z0-9`\-=[\]\\;',./]$/;

export interface KeyStroke {
    readonly modifiers: readonly Modifier[];
    /** Undefined for a modifier-only stroke such as the `shift` of `shift shift`. */
    readonly key: string | undefined;
}

export class KeyChordError extends Error { }

function isModifier(token: string): boolean {
    return MODIFIER_ALIASES[token] !== undefined;
}

export function parseStroke(stroke: string, platform: KeymapPlatform): KeyStroke {
    const tokens = stroke.toLowerCase().split('+');
    if (tokens.some(token => token === '')) {
        throw new KeyChordError(`Empty token in "${stroke}"`);
    }
    const modifiers = new Set<Modifier>();
    let key: string | undefined;
    for (const token of tokens) {
        if (isModifier(token)) {
            const modifier = MODIFIER_ALIASES[token] as Modifier;
            if (modifier === 'meta' && platform !== 'mac') {
                throw new KeyChordError(`"${stroke}": cmd/meta exists only on macOS`);
            }
            if (modifiers.has(modifier)) {
                throw new KeyChordError(`"${stroke}": duplicate modifier ${modifier}`);
            }
            modifiers.add(modifier);
            continue;
        }
        const name = KEY_ALIASES[token] ?? token;
        if (!NAMED_KEYS.has(name) && !SINGLE_CHAR_KEY.test(name)) {
            throw new KeyChordError(`"${stroke}": unknown key "${token}"`);
        }
        if (key !== undefined) {
            throw new KeyChordError(`"${stroke}": more than one non-modifier key`);
        }
        key = name;
    }
    return { modifiers: MODIFIER_ORDER.filter(m => modifiers.has(m)), key };
}

export function parseChord(keys: string, platform: KeymapPlatform): KeyStroke[] {
    const strokes = keys.trim().split(/\s+/);
    if (strokes.length === 0 || strokes[0] === '') {
        throw new KeyChordError('Empty key chord');
    }
    return strokes.map(stroke => parseStroke(stroke, platform));
}

/** Normalized form: lower case, canonical modifier order, aliases resolved (`cmd` → `meta`). */
export function normalizeChord(keys: string, platform: KeymapPlatform): string {
    return parseChord(keys, platform)
        .map(stroke => [...stroke.modifiers, ...(stroke.key !== undefined ? [stroke.key] : [])].join('+'))
        .join(' ');
}

const MAC_MODIFIER_SYMBOLS: Readonly<Record<Modifier, string>> = { ctrl: '⌃', alt: '⌥', shift: '⇧', meta: '⌘' };
const DEFAULT_MODIFIER_NAMES: Readonly<Record<Modifier, string>> = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: 'Meta' };
const KEY_LABELS: Readonly<Record<string, string>> = {
    escape: 'Esc', enter: 'Enter', tab: 'Tab', space: 'Space', backspace: 'Backspace', delete: 'Delete',
    left: '←', right: '→', up: '↑', down: '↓'
};

function keyLabel(key: string): string {
    return KEY_LABELS[key] ?? key.toUpperCase();
}

/** Human-readable form for docs: `Ctrl+Shift+N` on Windows/Linux, `⌘⇧O` on macOS. */
export function formatChord(keys: string, platform: KeymapPlatform): string {
    return parseChord(keys, platform).map(stroke => {
        const key = stroke.key !== undefined ? keyLabel(stroke.key) : undefined;
        if (platform === 'mac') {
            return stroke.modifiers.map(m => MAC_MODIFIER_SYMBOLS[m]).join('') + (key ?? '');
        }
        const names = stroke.modifiers.map(m => DEFAULT_MODIFIER_NAMES[m]);
        return [...names, ...(key !== undefined ? [key] : [])].join('+');
    }).join(' ');
}

const PHYSICAL_PUNCTUATION: Readonly<Record<string, string>> = {
    '`': 'Backquote', '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight', '\\': 'Backslash',
    ';': 'Semicolon', '\'': 'Quote', ',': 'Comma', '.': 'Period', '/': 'Slash'
};

function physicalKeyToken(key: string): string {
    if (/^[a-z]$/.test(key)) {
        return `[Key${key.toUpperCase()}]`;
    }
    if (/^[0-9]$/.test(key)) {
        return `[Digit${key}]`;
    }
    const code = PHYSICAL_PUNCTUATION[key];
    return code !== undefined ? `[${code}]` : key;
}

/**
 * Rewrites printable keys as physical scan codes (`cmd+shift+o` → `cmd+shift+[KeyO]`).
 * JetBrains shortcuts are positional: ⇧⌘O must work on a Russian or German layout too. Theia 1.77
 * resolves a plain `o` against the active layout as a logical character, which on non-Latin
 * layouts never matches the key event; a `[KeyO]` token is matched by `KeyboardEvent.code`.
 */
export function toPhysicalKeybinding(keys: string, platform: KeymapPlatform): string {
    return parseChord(keys, platform).map(stroke => {
        // Theia accepts any modifier order; `cmd` first reads like the macOS menus.
        const modifiers = [...stroke.modifiers.filter(m => m === 'meta'), ...stroke.modifiers.filter(m => m !== 'meta')];
        const tokens: string[] = modifiers.map(m => m === 'meta' ? 'cmd' : m);
        if (stroke.key !== undefined) {
            tokens.push(physicalKeyToken(stroke.key));
        }
        return tokens.join('+');
    }).join(' ');
}
