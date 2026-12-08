import { FirstRunChoice, FirstRunKeymap, FirstRunTheme } from './first-run-protocol.js';

/**
 * What the first-run dialog offers (stage 7). Pure data and helpers without Theia imports so the marker
 * format can be unit-tested in plain Node.
 */

export const DEFAULT_FIRST_RUN_KEYMAP: FirstRunKeymap = 'webstorm';
export const DEFAULT_FIRST_RUN_THEME: FirstRunTheme = 'forge-dark';

/** Preference written for the theme (Theia's own key). The keymap key comes from @forge/keymap. */
export const COLOR_THEME_PREFERENCE = 'workbench.colorTheme';

export interface ShortcutExample {
    readonly action: string;
    /** macOS key caps as shown in menus (Forge is macOS-only). */
    readonly keys: string;
}

export interface KeymapOption {
    readonly id: FirstRunKeymap;
    readonly label: string;
    readonly description: string;
    readonly examples: readonly ShortcutExample[];
}

export interface ThemeOption {
    readonly id: FirstRunTheme;
    readonly label: string;
    readonly description: string;
    readonly kind: 'dark' | 'light';
}

export const KEYMAP_OPTIONS: readonly KeymapOption[] = [
    {
        id: 'webstorm',
        label: 'WebStorm',
        description: 'JetBrains shortcuts, the same muscle memory as WebStorm and IntelliJ IDEA.',
        examples: [
            { action: 'Search Everywhere', keys: '⇧⇧' },
            { action: 'Go to File', keys: '⇧⌘O' },
            { action: 'Find Action', keys: '⇧⌘A' }
        ]
    },
    {
        id: 'vscode',
        label: 'VS Code',
        description: 'Visual Studio Code default shortcuts, without the WebStorm overrides.',
        examples: [
            { action: 'Quick Open', keys: '⌘P' },
            { action: 'Command Palette', keys: '⇧⌘P' },
            { action: 'Go to Line', keys: '⌃G' }
        ]
    }
];

export const THEME_OPTIONS: readonly ThemeOption[] = [
    { id: 'forge-dark', label: 'Forge Dark', description: 'Dark interface, easy on the eyes at night.', kind: 'dark' },
    { id: 'forge-light', label: 'Forge Light', description: 'Bright interface for well-lit rooms.', kind: 'light' }
];

export function isFirstRunKeymap(value: unknown): value is FirstRunKeymap {
    return value === 'webstorm' || value === 'vscode';
}

export function isFirstRunTheme(value: unknown): value is FirstRunTheme {
    return value === 'forge-dark' || value === 'forge-light';
}

export function defaultFirstRunChoice(completedAt: number): FirstRunChoice {
    return { keymap: DEFAULT_FIRST_RUN_KEYMAP, theme: DEFAULT_FIRST_RUN_THEME, completedAt };
}

/**
 * The marker's content, validated. A marker written by an older or broken build still counts as "first run
 * done" (the file exists); this only decides which choice is reported back.
 */
export function parseFirstRunChoice(text: string): FirstRunChoice | undefined {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return undefined;
    }
    if (typeof value !== 'object' || value === null) {
        return undefined;
    }
    const record = value as Record<string, unknown>;
    if (!isFirstRunKeymap(record.keymap) || !isFirstRunTheme(record.theme)) {
        return undefined;
    }
    const completedAt = typeof record.completedAt === 'number' && Number.isFinite(record.completedAt) ? record.completedAt : 0;
    return { keymap: record.keymap, theme: record.theme, completedAt };
}

/** Sanitizes a choice coming over RPC before it is written. */
export function normalizeFirstRunChoice(choice: Partial<FirstRunChoice> | undefined, now: number): FirstRunChoice {
    return {
        keymap: isFirstRunKeymap(choice?.keymap) ? choice.keymap : DEFAULT_FIRST_RUN_KEYMAP,
        theme: isFirstRunTheme(choice?.theme) ? choice.theme : DEFAULT_FIRST_RUN_THEME,
        completedAt: typeof choice?.completedAt === 'number' && Number.isFinite(choice.completedAt) && choice.completedAt > 0 ? choice.completedAt : now
    };
}

/**
 * The selection a dialog starts with: the user's current keymap and, when the current theme is one of the two
 * Forge themes, that theme; anything else (a plugin theme) starts from the default.
 */
export function initialSelection(currentKeymap: unknown, currentThemeId: string | undefined): { keymap: FirstRunKeymap; theme: FirstRunTheme } {
    return {
        keymap: isFirstRunKeymap(currentKeymap) ? currentKeymap : DEFAULT_FIRST_RUN_KEYMAP,
        theme: isFirstRunTheme(currentThemeId) ? currentThemeId : DEFAULT_FIRST_RUN_THEME
    };
}
