import type { Color, ColorDefaults, ColorTransformation } from '@theia/core/lib/common/color';

/**
 * Forge design tokens.
 *
 * Colour tokens are registered as Theia colours (`forge.<name with dots>`), so the active theme
 * drives them: Forge Dark/Light set them explicitly, any other (VS Code) theme gets them through
 * defaults that reference standard workbench colours. Theia emits each colour as
 * `--theia-forge-<name>`; `style/tokens.css` aliases it to the public `--forge-<name>` variable.
 *
 * Size tokens are plain CSS variables defined in `style/tokens.css`.
 */

/** Public colour token names; the CSS variable is `--forge-<name>`. Do not rename: other packages use them. */
export const COLOR_TOKEN_NAMES = [
    'bg',
    'bg-panel',
    'bg-popup',
    'bg-input',
    'bg-hover',
    'bg-row-hover',
    'bg-active',
    'bg-selected',
    'bg-selected-inactive',
    'border',
    'text',
    'text-muted',
    'text-selected',
    'icon',
    'accent',
    'accent-hover',
    'accent-muted',
    'accent-foreground',
    'link',
    'success',
    'warning',
    'error',
    'info',
    'shadow',
    'project-1',
    'project-2',
    'project-3',
    'project-4',
    'project-5',
    'project-6',
    'diff-modified',
    'diff-modified-word',
    'diff-added',
    'diff-added-word',
    'diff-deleted'
] as const;

export type ColorTokenName = typeof COLOR_TOKEN_NAMES[number];

export interface ColorTokenSpec {
    readonly description: string;
    /** Value for themes that do not set the token: references to standard workbench colours. */
    readonly defaults: ColorDefaults | Color;
}

function transparent(colorId: string, factor: number): ColorTransformation {
    return { kind: 'transparent', v: colorId, f: factor };
}

export const COLOR_TOKENS: Readonly<Record<ColorTokenName, ColorTokenSpec>> = {
    'bg': { description: 'Editor background', defaults: 'editor.background' },
    'bg-panel': { description: 'Tool window, header and status bar background', defaults: 'sideBar.background' },
    'bg-popup': { description: 'Popup, menu and dialog background', defaults: 'editorWidget.background' },
    'bg-input': { description: 'Text field background', defaults: 'input.background' },
    'bg-hover': { description: 'Hovered toolbar button background', defaults: 'toolbar.hoverBackground' },
    'bg-row-hover': { description: 'Hovered list or tree row background', defaults: 'list.hoverBackground' },
    'bg-active': { description: 'Pressed or toggled-on button background (e.g. an open tool window)', defaults: 'toolbar.activeBackground' },
    'bg-selected': { description: 'Selected row background in a focused list', defaults: 'list.activeSelectionBackground' },
    'bg-selected-inactive': { description: 'Selected row background in an unfocused list', defaults: 'list.inactiveSelectionBackground' },
    'border': { description: 'Separators and panel borders', defaults: 'panel.border' },
    'text': { description: 'Primary text', defaults: 'foreground' },
    'text-muted': { description: 'Secondary text, at least 4.5:1 on bg-panel', defaults: 'descriptionForeground' },
    'text-selected': { description: 'Text on bg-selected', defaults: 'list.activeSelectionForeground' },
    'icon': { description: 'Monochrome UI icons', defaults: 'icon.foreground' },
    'accent': { description: 'The single accent colour: focus ring, primary button, active tab line', defaults: 'focusBorder' },
    'accent-hover': { description: 'Hovered primary button', defaults: 'button.hoverBackground' },
    'accent-muted': { description: 'Translucent accent for drop targets and toggled options', defaults: transparent('forge.accent', 0.3) },
    'accent-foreground': { description: 'Text and icons on accent backgrounds', defaults: 'button.foreground' },
    'link': { description: 'Links and match highlights', defaults: 'textLink.foreground' },
    'success': { description: 'Success, added', defaults: 'terminal.ansiGreen' },
    'warning': { description: 'Warning', defaults: 'editorWarning.foreground' },
    'error': { description: 'Error, failed', defaults: 'editorError.foreground' },
    'info': { description: 'Information', defaults: 'editorInfo.foreground' },
    'shadow': { description: 'Popup shadow colour', defaults: 'widget.shadow' },
    'project-1': { description: 'Project tab and Recent Projects avatar, colour 1 of 6 (white text on it)', defaults: 'terminal.ansiBlue' },
    'project-2': { description: 'Project tab and Recent Projects avatar, colour 2 of 6 (white text on it)', defaults: 'terminal.ansiGreen' },
    'project-3': { description: 'Project tab and Recent Projects avatar, colour 3 of 6 (white text on it)', defaults: 'terminal.ansiYellow' },
    'project-4': { description: 'Project tab and Recent Projects avatar, colour 4 of 6 (white text on it)', defaults: 'terminal.ansiMagenta' },
    'project-5': { description: 'Project tab and Recent Projects avatar, colour 5 of 6 (white text on it)', defaults: 'terminal.ansiRed' },
    'project-6': { description: 'Project tab and Recent Projects avatar, colour 6 of 6 (white text on it)', defaults: 'terminal.ansiCyan' },
    'diff-modified': { description: 'Diff: changed lines on both sides and the ribbon between them (WebStorm blue)', defaults: transparent('editorGutter.modifiedBackground', 0.2) },
    'diff-modified-word': { description: 'Diff: changed words inside changed lines', defaults: transparent('editorGutter.modifiedBackground', 0.45) },
    'diff-added': { description: 'Diff: added lines and their ribbon', defaults: 'diffEditor.insertedLineBackground' },
    'diff-added-word': { description: 'Diff: added text inside added lines', defaults: 'diffEditor.insertedTextBackground' },
    'diff-deleted': { description: 'Diff: deleted lines and their ribbon (grey, never red)', defaults: transparent('descriptionForeground', 0.18) }
};

/** Size, typography and motion tokens (CSS only), with their values. */
export const SIZE_TOKENS = {
    'header-height': '40px',
    'statusbar-height': '24px',
    'stripe-width': '40px',
    'row-height': '24px',
    'row-height-compact': '20px',
    'radius': '6px',
    'radius-popup': '8px',
    'space': '4px',
    'icon-size': '16px',
    'font-ui': "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    'font-code': "'JetBrains Mono', Menlo, Consolas, monospace",
    'font-size': '13px',
    'font-size-small': '12px',
    'anim-panel': '120ms',
    'anim-hover': '80ms',
    'focus-ring': '2px solid var(--forge-accent)',
    // Layer of Forge popups (branches, Find in Files, run configurations): above Theia's tab bar toolbars
    // (1001), below its dialogs (5000) and menus (10000).
    'z-popup': '2000'
} as const;

export type SizeTokenName = keyof typeof SIZE_TOKENS;

/** `bg-panel` → `forge.bg.panel` (the Theia colour id). */
export function colorId(name: ColorTokenName): string {
    return `forge.${name.replace(/-/g, '.')}`;
}

/** `bg-panel` → `--forge-bg-panel` (the public CSS variable). */
export function cssVar(name: ColorTokenName | SizeTokenName): string {
    return `--forge-${name}`;
}

/** `bg-panel` → `--theia-forge-bg-panel` (the variable Theia emits for the colour). */
export function theiaCssVar(name: ColorTokenName): string {
    return `--theia-${colorId(name).replace(/\./g, '-')}`;
}
