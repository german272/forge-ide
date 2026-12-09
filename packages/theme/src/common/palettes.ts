import type { ColorTokenName } from './tokens.js';

/** Editor chrome colours that have no public token. 6- or 8-digit hex only (Monaco requirement). */
export interface EditorColors {
    readonly lineHighlight: string;
    readonly lineNumber: string;
    readonly lineNumberActive: string;
    readonly cursor: string;
    readonly selection: string;
    readonly selectionInactive: string;
    readonly selectionHighlight: string;
    readonly wordHighlight: string;
    readonly wordHighlightStrong: string;
    readonly findMatch: string;
    readonly findMatchHighlight: string;
    readonly bracketMatch: string;
    readonly indentGuide: string;
    readonly indentGuideActive: string;
    readonly whitespace: string;
    readonly inputBorder: string;
    readonly secondaryButton: string;
    readonly scrollbarSlider: string;
    readonly scrollbarSliderHover: string;
    readonly scrollbarSliderActive: string;
    readonly diffInserted: string;
    readonly diffRemoved: string;
    readonly inlayHintBackground: string;
}

/** Syntax colours (TextMate scopes), JetBrains New UI flavour. */
export interface SyntaxColors {
    readonly plain: string;
    readonly comment: string;
    readonly keyword: string;
    readonly string: string;
    readonly escape: string;
    readonly number: string;
    readonly function: string;
    readonly type: string;
    readonly annotation: string;
    readonly property: string;
    readonly constant: string;
    readonly tag: string;
    readonly attribute: string;
    readonly regexp: string;
    readonly invalid: string;
}

export interface AnsiColors {
    readonly black: string;
    readonly red: string;
    readonly green: string;
    readonly yellow: string;
    readonly blue: string;
    readonly magenta: string;
    readonly cyan: string;
    readonly white: string;
    readonly brightBlack: string;
    readonly brightRed: string;
    readonly brightGreen: string;
    readonly brightYellow: string;
    readonly brightBlue: string;
    readonly brightMagenta: string;
    readonly brightCyan: string;
    readonly brightWhite: string;
}

export type ForgeThemeType = 'dark' | 'light';

export interface ForgePalette {
    readonly id: string;
    readonly label: string;
    readonly type: ForgeThemeType;
    readonly tokens: Readonly<Record<ColorTokenName, string>>;
    readonly editor: EditorColors;
    readonly syntax: SyntaxColors;
    readonly ansi: AnsiColors;
}

export const FORGE_DARK_ID = 'forge-dark';
export const FORGE_LIGHT_ID = 'forge-light';

/** Values from docs/spec.md "Токены" and docs/design/Main.dc.html (variant A). */
export const FORGE_DARK: ForgePalette = {
    id: FORGE_DARK_ID,
    label: 'Forge Dark',
    type: 'dark',
    tokens: {
        'bg': '#141518',
        'bg-panel': '#1C1D20',
        'bg-popup': '#202125',
        'bg-input': '#141518',
        'bg-hover': '#2C2E33',
        'bg-row-hover': '#232529',
        'bg-active': '#36383D',
        'bg-selected': '#2E436E',
        'bg-selected-inactive': '#2A2C31',
        'border': '#2C2E33',
        'text': '#DFE1E5',
        'text-muted': '#9DA0A8',
        'text-selected': '#FFFFFF',
        'icon': '#C9CCD1',
        'accent': '#3574F0',
        'accent-hover': '#4682FA',
        'accent-muted': '#3574F04D',
        'accent-foreground': '#FFFFFF',
        'link': '#6F9EF5',
        'success': '#5FAD65',
        'warning': '#E0B252',
        'error': '#E06C75',
        'info': '#6F9EF5',
        'shadow': '#00000059',
        'project-1': '#3574F0',
        'project-2': '#3F8F5A',
        'project-3': '#A87F28',
        'project-4': '#7A5CC9',
        'project-5': '#B4545E',
        'project-6': '#2F8A8F',
        'diff-modified': '#3574F033',
        'diff-modified-word': '#3574F070',
        'diff-added': '#5FAD652E',
        'diff-added-word': '#5FAD6566',
        'diff-deleted': '#9DA0A82B'
    },
    editor: {
        lineHighlight: '#1D1F24',
        lineNumber: '#858990',
        lineNumberActive: '#C9CCD1',
        cursor: '#DFE1E5',
        selection: '#2B4270',
        selectionInactive: '#2B427080',
        selectionHighlight: '#3574F026',
        wordHighlight: '#3574F026',
        wordHighlightStrong: '#3574F040',
        findMatch: '#6F5A1F',
        findMatchHighlight: '#E0B25233',
        bracketMatch: '#3574F033',
        indentGuide: '#26282C',
        indentGuideActive: '#3A3D42',
        whitespace: '#3A3D42',
        inputBorder: '#393B40',
        secondaryButton: '#2C2E33',
        scrollbarSlider: '#DFE1E51F',
        scrollbarSliderHover: '#DFE1E533',
        scrollbarSliderActive: '#DFE1E547',
        diffInserted: '#5FAD6526',
        diffRemoved: '#E06C7526',
        inlayHintBackground: '#2C2E3399'
    },
    syntax: {
        plain: '#DFE1E5',
        comment: '#858990',
        keyword: '#E3A15F',
        string: '#8CC57F',
        escape: '#E3A15F',
        number: '#C4A5F5',
        function: '#6CB6FF',
        type: '#4FC1C9',
        annotation: '#D7BA7D',
        property: '#C77DBB',
        constant: '#C77DBB',
        tag: '#D5B778',
        attribute: '#B4B8BF',
        regexp: '#4FC1C9',
        invalid: '#E06C75'
    },
    ansi: {
        black: '#1C1D20',
        red: '#E06C75',
        green: '#5FAD65',
        yellow: '#E0B252',
        blue: '#6F9EF5',
        magenta: '#C77DBB',
        cyan: '#4FC1C9',
        white: '#DFE1E5',
        brightBlack: '#858990',
        brightRed: '#F0828A',
        brightGreen: '#7CC782',
        brightYellow: '#F0C970',
        brightBlue: '#9DBCF8',
        brightMagenta: '#DA9BD0',
        brightCyan: '#73D6DD',
        brightWhite: '#FFFFFF'
    }
};

/** Light values follow the JetBrains New UI light palette, tokens from docs/spec.md. */
export const FORGE_LIGHT: ForgePalette = {
    id: FORGE_LIGHT_ID,
    label: 'Forge Light',
    type: 'light',
    tokens: {
        'bg': '#FFFFFF',
        'bg-panel': '#F7F8FA',
        'bg-popup': '#FFFFFF',
        'bg-input': '#FFFFFF',
        'bg-hover': '#DFE1E5',
        'bg-row-hover': '#EBECF0',
        'bg-active': '#D3D5DB',
        'bg-selected': '#D5E1FF',
        'bg-selected-inactive': '#E4E6EB',
        'border': '#EBECF0',
        'text': '#1E1F22',
        'text-muted': '#6C707E',
        'text-selected': '#1E1F22',
        'icon': '#6C707E',
        'accent': '#3574F0',
        'accent-hover': '#3369D6',
        'accent-muted': '#3574F040',
        'accent-foreground': '#FFFFFF',
        'link': '#2E62D9',
        'success': '#208A3C',
        'warning': '#C27D04',
        'error': '#DB3B4B',
        'info': '#3574F0',
        'shadow': '#0000002E',
        'project-1': '#3574F0',
        'project-2': '#3F8F5A',
        'project-3': '#A87F28',
        'project-4': '#7A5CC9',
        'project-5': '#B4545E',
        'project-6': '#2F8A8F',
        'diff-modified': '#3574F024',
        'diff-modified-word': '#3574F05C',
        'diff-added': '#208A3C21',
        'diff-added-word': '#208A3C4D',
        'diff-deleted': '#6C707E24'
    },
    editor: {
        lineHighlight: '#F5F8FE',
        lineNumber: '#AEB3C2',
        lineNumberActive: '#767A8A',
        cursor: '#1E1F22',
        selection: '#A6D2FF',
        selectionInactive: '#D5E1FF',
        selectionHighlight: '#3574F01F',
        wordHighlight: '#3574F01F',
        wordHighlightStrong: '#3574F033',
        findMatch: '#F2CC60',
        findMatchHighlight: '#F2CC6066',
        bracketMatch: '#3574F026',
        indentGuide: '#EBECF0',
        indentGuideActive: '#C9CCD6',
        whitespace: '#C9CCD6',
        inputBorder: '#C9CCD6',
        secondaryButton: '#EBECF0',
        scrollbarSlider: '#1E1F221F',
        scrollbarSliderHover: '#1E1F2233',
        scrollbarSliderActive: '#1E1F2247',
        diffInserted: '#208A3C1F',
        diffRemoved: '#DB3B4B1F',
        inlayHintBackground: '#EBECF099'
    },
    syntax: {
        plain: '#1E1F22',
        comment: '#8C8C8C',
        keyword: '#0033B3',
        string: '#067D17',
        escape: '#0037A6',
        number: '#1750EB',
        function: '#00627A',
        type: '#007E8A',
        annotation: '#9E880D',
        property: '#871094',
        constant: '#871094',
        tag: '#0033B3',
        attribute: '#174AD4',
        regexp: '#264EFF',
        invalid: '#DB3B4B'
    },
    ansi: {
        black: '#1E1F22',
        red: '#DB3B4B',
        green: '#208A3C',
        yellow: '#C27D04',
        blue: '#3574F0',
        magenta: '#871094',
        cyan: '#007E8A',
        white: '#B4B8BF',
        brightBlack: '#6C707E',
        brightRed: '#E55765',
        brightGreen: '#3FA35B',
        brightYellow: '#D89B28',
        brightBlue: '#5A8DF5',
        brightMagenta: '#A33FB0',
        brightCyan: '#1A9AA6',
        brightWhite: '#FFFFFF'
    }
};

export const FORGE_PALETTES: readonly ForgePalette[] = [FORGE_DARK, FORGE_LIGHT];
