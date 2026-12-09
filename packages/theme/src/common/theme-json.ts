import { COLOR_TOKEN_NAMES, colorId } from './tokens.js';
import type { ForgePalette, SyntaxColors } from './palettes.js';

/** The subset of the VS Code colour theme format that Forge themes use. */
export interface VsCodeTokenColor {
    readonly name: string;
    readonly scope: readonly string[];
    readonly settings: {
        readonly foreground?: string;
        readonly fontStyle?: string;
    };
}

export interface VsCodeThemeJson {
    readonly name: string;
    readonly type: 'dark' | 'light';
    readonly colors: Readonly<Record<string, string>>;
    readonly tokenColors: readonly VsCodeTokenColor[];
}

const NONE = '#00000000';

/** Workbench, editor and terminal colours of a Forge theme, plus its `forge.*` token colours. */
export function buildWorkbenchColors(p: ForgePalette): Record<string, string> {
    const t = p.tokens;
    const e = p.editor;
    const a = p.ansi;
    const colors: Record<string, string> = {
        // base
        'foreground': t.text,
        'descriptionForeground': t['text-muted'],
        'errorForeground': t.error,
        'focusBorder': t.accent,
        'icon.foreground': t.icon,
        'widget.shadow': t.shadow,
        'widget.border': t.border,
        'selection.background': e.selection,
        'sash.hoverBorder': t.accent,
        'sash.activeBorder': t.accent,
        'textLink.foreground': t.link,
        'textLink.activeForeground': t.link,
        'textPreformat.foreground': t.text,
        'textBlockQuote.background': t['bg-panel'],
        'textBlockQuote.border': t.border,
        'textCodeBlock.background': t['bg-panel'],
        'toolbar.hoverBackground': t['bg-hover'],
        'toolbar.activeBackground': t['bg-active'],

        // window chrome
        'titleBar.activeBackground': t['bg-panel'],
        'titleBar.inactiveBackground': t['bg-panel'],
        'titleBar.activeForeground': t.text,
        'titleBar.inactiveForeground': t['text-muted'],
        'titleBar.border': t.border,
        'mainToolbar.background': t['bg-panel'],
        'mainToolbar.foreground': t.text,
        'menubar.selectionBackground': t['bg-hover'],
        'menubar.selectionForeground': t.text,
        'menu.background': t['bg-popup'],
        'menu.foreground': t.text,
        'menu.border': t.border,
        'menu.selectionBackground': t['bg-selected'],
        'menu.selectionForeground': t['text-selected'],
        'menu.separatorBackground': t.border,
        'activityBar.background': t['bg-panel'],
        'activityBar.foreground': t.text,
        'activityBar.inactiveForeground': t['text-muted'],
        'activityBar.border': t.border,
        'activityBar.activeBorder': NONE,
        'activityBar.activeBackground': t['bg-active'],
        'activityBarBadge.background': t.accent,
        'activityBarBadge.foreground': t['accent-foreground'],
        'sideBar.background': t['bg-panel'],
        'sideBar.foreground': t.text,
        'sideBar.border': t.border,
        'sideBarTitle.foreground': t.text,
        'sideBarSectionHeader.background': t['bg-panel'],
        'sideBarSectionHeader.foreground': t.text,
        'sideBarSectionHeader.border': NONE,
        'panel.background': t['bg-panel'],
        'panel.border': t.border,
        'panelTitle.activeForeground': t.text,
        'panelTitle.inactiveForeground': t['text-muted'],
        'panelTitle.activeBorder': t.accent,
        'panelInput.border': t.border,
        'panelSection.border': t.border,
        'statusBar.background': t['bg-panel'],
        'statusBar.foreground': t['text-muted'],
        'statusBar.border': t.border,
        'statusBar.noFolderBackground': t['bg-panel'],
        'statusBar.noFolderForeground': t['text-muted'],
        'statusBar.debuggingBackground': t['bg-panel'],
        'statusBar.debuggingForeground': t.warning,
        'statusBar.offlineBackground': t['bg-panel'],
        'statusBar.offlineForeground': t.error,
        'statusBarItem.hoverBackground': t['bg-hover'],
        'statusBarItem.hoverForeground': t.text,
        'statusBarItem.activeBackground': t['bg-active'],
        'statusBarItem.remoteBackground': t['bg-panel'],
        'statusBarItem.remoteForeground': t['text-muted'],
        'statusBarItem.prominentBackground': t['bg-hover'],
        'statusBarItem.prominentForeground': t.text,
        'statusBarItem.errorBackground': t['bg-panel'],
        'statusBarItem.errorForeground': t.error,
        'statusBarItem.warningBackground': t['bg-panel'],
        'statusBarItem.warningForeground': t.warning,

        // editor groups and tabs: flat, a 2px accent line under the active tab
        'editorGroup.border': t.border,
        'editorGroup.dropBackground': t['accent-muted'],
        'editorGroupHeader.tabsBackground': t.bg,
        'editorGroupHeader.tabsBorder': t.border,
        'editorGroupHeader.noTabsBackground': t.bg,
        'tab.activeBackground': t.bg,
        'tab.unfocusedActiveBackground': t.bg,
        'tab.inactiveBackground': t.bg,
        'tab.activeForeground': t.text,
        'tab.unfocusedActiveForeground': t.text,
        'tab.inactiveForeground': t['text-muted'],
        'tab.unfocusedInactiveForeground': t['text-muted'],
        'tab.border': NONE,
        'tab.activeBorder': t.accent,
        'tab.unfocusedActiveBorder': t['text-muted'],
        'tab.activeBorderTop': NONE,
        'tab.unfocusedActiveBorderTop': NONE,
        'tab.hoverBackground': t['bg-row-hover'],
        'tab.unfocusedHoverBackground': t['bg-row-hover'],
        'tab.activeModifiedBorder': t.link,
        'tab.inactiveModifiedBorder': t.link,
        'tab.unfocusedActiveModifiedBorder': t.link,
        'tab.unfocusedInactiveModifiedBorder': t.link,
        'breadcrumb.background': t.bg,
        'breadcrumb.foreground': t['text-muted'],
        'breadcrumb.focusForeground': t.text,
        'breadcrumb.activeSelectionForeground': t.text,
        'breadcrumbPicker.background': t['bg-popup'],

        // lists and trees
        'list.activeSelectionBackground': t['bg-selected'],
        'list.activeSelectionForeground': t['text-selected'],
        'list.activeSelectionIconForeground': t['text-selected'],
        'list.inactiveSelectionBackground': t['bg-selected-inactive'],
        'list.inactiveSelectionForeground': t.text,
        'list.hoverBackground': t['bg-row-hover'],
        'list.hoverForeground': t.text,
        'list.focusBackground': NONE,
        'list.focusOutline': t.accent,
        'list.focusAndSelectionOutline': NONE,
        'list.inactiveFocusOutline': NONE,
        'list.highlightForeground': t.link,
        'list.focusHighlightForeground': t.link,
        'list.errorForeground': t.error,
        'list.warningForeground': t.warning,
        'list.dropBackground': t['accent-muted'],
        'list.filterMatchBackground': e.findMatchHighlight,
        'listFilterWidget.background': t['bg-popup'],
        'listFilterWidget.outline': t.accent,
        'listFilterWidget.noMatchesOutline': t.error,
        'tree.indentGuidesStroke': e.indentGuide,
        'tree.inactiveIndentGuidesStroke': NONE,

        // inputs and buttons
        'input.background': t['bg-input'],
        'input.foreground': t.text,
        'input.border': e.inputBorder,
        'input.placeholderForeground': t['text-muted'],
        'inputOption.activeBackground': t['accent-muted'],
        'inputOption.activeBorder': NONE,
        'inputOption.activeForeground': t.text,
        'inputOption.hoverBackground': t['bg-hover'],
        'inputValidation.errorBackground': t['bg-popup'],
        'inputValidation.errorBorder': t.error,
        'inputValidation.warningBackground': t['bg-popup'],
        'inputValidation.warningBorder': t.warning,
        'inputValidation.infoBackground': t['bg-popup'],
        'inputValidation.infoBorder': t.info,
        'dropdown.background': t['bg-input'],
        'dropdown.listBackground': t['bg-popup'],
        'dropdown.border': e.inputBorder,
        'dropdown.foreground': t.text,
        'checkbox.background': t['bg-input'],
        'checkbox.border': e.inputBorder,
        'checkbox.foreground': t.text,
        'button.background': t.accent,
        'button.foreground': t['accent-foreground'],
        'button.hoverBackground': t['accent-hover'],
        'button.border': NONE,
        'button.separator': t['accent-muted'],
        'secondaryButton.background': e.secondaryButton,
        'secondaryButton.foreground': t.text,
        'secondaryButton.hoverBackground': t['bg-active'],
        'badge.background': t.accent,
        'badge.foreground': t['accent-foreground'],
        'progressBar.background': t.accent,
        'keybindingLabel.background': NONE,
        'keybindingLabel.foreground': t['text-muted'],
        'keybindingLabel.border': t.border,
        'keybindingLabel.bottomBorder': t.border,

        // scrollbars: thin, no shadow
        'scrollbar.shadow': NONE,
        'scrollbarSlider.background': e.scrollbarSlider,
        'scrollbarSlider.hoverBackground': e.scrollbarSliderHover,
        'scrollbarSlider.activeBackground': e.scrollbarSliderActive,

        // popups
        'quickInput.background': t['bg-popup'],
        'quickInput.foreground': t.text,
        'quickInputTitle.background': t['bg-popup'],
        'quickInputList.focusBackground': t['bg-selected'],
        'quickInputList.focusForeground': t['text-selected'],
        'quickInputList.focusIconForeground': t['text-selected'],
        'pickerGroup.border': t.border,
        'pickerGroup.foreground': t['text-muted'],
        'notifications.background': t['bg-popup'],
        'notifications.foreground': t.text,
        'notifications.border': t.border,
        'notificationCenterHeader.background': t['bg-popup'],
        'notificationCenterHeader.foreground': t.text,
        'notificationToast.border': t.border,
        'notificationsErrorIcon.foreground': t.error,
        'notificationsWarningIcon.foreground': t.warning,
        'notificationsInfoIcon.foreground': t.info,
        'notificationLink.foreground': t.link,
        'editorWidget.background': t['bg-popup'],
        'editorWidget.foreground': t.text,
        'editorWidget.border': t.border,
        'editorSuggestWidget.background': t['bg-popup'],
        'editorSuggestWidget.border': t.border,
        'editorSuggestWidget.foreground': t.text,
        'editorSuggestWidget.selectedBackground': t['bg-selected'],
        'editorSuggestWidget.selectedForeground': t['text-selected'],
        'editorSuggestWidget.highlightForeground': t.link,
        'editorSuggestWidget.focusHighlightForeground': t.link,
        'editorHoverWidget.background': t['bg-popup'],
        'editorHoverWidget.border': t.border,
        'editorHoverWidget.foreground': t.text,

        // editor
        'editor.background': t.bg,
        'editor.foreground': p.syntax.plain,
        'editorLineNumber.foreground': e.lineNumber,
        'editorLineNumber.activeForeground': e.lineNumberActive,
        'editorCursor.foreground': e.cursor,
        'editor.lineHighlightBackground': e.lineHighlight,
        'editor.lineHighlightBorder': NONE,
        'editor.selectionBackground': e.selection,
        'editor.inactiveSelectionBackground': e.selectionInactive,
        'editor.selectionHighlightBackground': e.selectionHighlight,
        'editor.wordHighlightBackground': e.wordHighlight,
        'editor.wordHighlightStrongBackground': e.wordHighlightStrong,
        'editor.findMatchBackground': e.findMatch,
        'editor.findMatchHighlightBackground': e.findMatchHighlight,
        'editor.findMatchBorder': NONE,
        'editor.findMatchHighlightBorder': NONE,
        'editorBracketMatch.background': e.bracketMatch,
        'editorBracketMatch.border': NONE,
        'editorIndentGuide.background1': e.indentGuide,
        'editorIndentGuide.activeBackground1': e.indentGuideActive,
        'editorWhitespace.foreground': e.whitespace,
        'editorRuler.foreground': e.indentGuide,
        'editorGutter.background': t.bg,
        'editorGutter.modifiedBackground': t.link,
        'editorGutter.addedBackground': t.success,
        'editorGutter.deletedBackground': t.error,
        'editorOverviewRuler.border': NONE,
        'editorError.foreground': t.error,
        'editorWarning.foreground': t.warning,
        'editorInfo.foreground': t.info,
        'editorLink.activeForeground': t.link,
        'editorCodeLens.foreground': t['text-muted'],
        'editorInlayHint.foreground': t['text-muted'],
        'editorInlayHint.background': e.inlayHintBackground,
        'diffEditor.insertedTextBackground': e.diffInserted,
        'diffEditor.removedTextBackground': e.diffRemoved,
        // The overview ruler of a diff (a canvas, so not reachable from diff.css): WebStorm green and grey.
        'diffEditorOverview.insertedForeground': `${t.success}99`,
        'diffEditorOverview.removedForeground': `${t['text-muted']}80`,
        'editorOverviewRuler.addedForeground': `${t.success}99`,
        'editorOverviewRuler.deletedForeground': `${t['text-muted']}80`,
        'minimap.background': t.bg,

        // terminal
        'terminal.background': t.bg,
        'terminal.foreground': t.text,
        'terminalCursor.foreground': e.cursor,
        'terminal.selectionBackground': e.selection,
        'terminal.border': t.border,
        'terminal.ansiBlack': a.black,
        'terminal.ansiRed': a.red,
        'terminal.ansiGreen': a.green,
        'terminal.ansiYellow': a.yellow,
        'terminal.ansiBlue': a.blue,
        'terminal.ansiMagenta': a.magenta,
        'terminal.ansiCyan': a.cyan,
        'terminal.ansiWhite': a.white,
        'terminal.ansiBrightBlack': a.brightBlack,
        'terminal.ansiBrightRed': a.brightRed,
        'terminal.ansiBrightGreen': a.brightGreen,
        'terminal.ansiBrightYellow': a.brightYellow,
        'terminal.ansiBrightBlue': a.brightBlue,
        'terminal.ansiBrightMagenta': a.brightMagenta,
        'terminal.ansiBrightCyan': a.brightCyan,
        'terminal.ansiBrightWhite': a.brightWhite
    };
    for (const name of COLOR_TOKEN_NAMES) {
        colors[colorId(name)] = t[name];
    }
    return colors;
}

function rule(name: string, scope: readonly string[], foreground: string, fontStyle?: string): VsCodeTokenColor {
    return { name, scope, settings: fontStyle === undefined ? { foreground } : { foreground, fontStyle } };
}

/** TextMate token colours. Later rules win for equally specific scopes. */
export function buildTokenColors(s: SyntaxColors): VsCodeTokenColor[] {
    return [
        rule('Comment', ['comment', 'punctuation.definition.comment'], s.comment, 'italic'),
        rule('Doc comment tag', ['storage.type.class.jsdoc', 'punctuation.definition.block.tag.jsdoc'], s.comment, 'italic bold'),
        rule('String', ['string', 'punctuation.definition.string', 'string.template'], s.string),
        rule('Template expression', ['punctuation.definition.template-expression', 'punctuation.section.embedded'], s.keyword),
        rule('Escape', ['constant.character.escape', 'constant.character.entity'], s.escape),
        rule('Regexp', ['string.regexp'], s.regexp),
        rule('Number', ['constant.numeric', 'keyword.other.unit'], s.number),
        rule('Language constant', ['constant.language', 'variable.language.this', 'variable.language.super', 'variable.language.self'], s.keyword),
        rule('Keyword', [
            'keyword', 'keyword.control', 'keyword.operator.new', 'keyword.operator.expression', 'keyword.operator.logical.python',
            'storage', 'storage.type', 'storage.modifier', 'support.type.primitive', 'support.type.builtin'
        ], s.keyword),
        rule('Operator', ['keyword.operator', 'punctuation'], s.plain),
        rule('Function', ['entity.name.function', 'support.function', 'meta.function-call entity.name.function'], s.function),
        rule('Type', [
            'entity.name.type', 'entity.name.class', 'entity.name.namespace', 'entity.other.inherited-class',
            'support.class', 'support.type', 'entity.name.type.module'
        ], s.type),
        rule('Annotation', [
            'meta.decorator', 'punctuation.decorator', 'meta.decorator entity.name.function', 'meta.decorator variable.other.readwrite',
            'storage.type.annotation', 'entity.name.function.decorator'
        ], s.annotation),
        rule('Property', [
            'variable.other.property', 'variable.other.object.property', 'support.variable.property', 'meta.object-literal.key',
            'entity.name.variable.property', 'support.type.property-name'
        ], s.property),
        rule('Constant', ['variable.other.constant', 'variable.other.enummember', 'entity.name.constant'], s.constant),
        rule('Tag', ['entity.name.tag', 'punctuation.definition.tag'], s.tag),
        rule('Attribute', ['entity.other.attribute-name'], s.attribute),
        rule('CSS selector', ['entity.other.attribute-name.class.css', 'entity.other.attribute-name.id.css', 'entity.name.tag.css'], s.keyword),
        rule('CSS value', ['support.constant.property-value', 'support.constant.color', 'constant.other.color'], s.string),
        rule('Markup heading', ['markup.heading', 'entity.name.section'], s.keyword, 'bold'),
        rule('Markup bold', ['markup.bold'], s.plain, 'bold'),
        rule('Markup italic', ['markup.italic'], s.plain, 'italic'),
        rule('Markup code', ['markup.inline.raw', 'markup.fenced_code', 'markup.raw'], s.string),
        rule('Markup link', ['markup.underline.link', 'string.other.link'], s.function, 'underline'),
        rule('Markup inserted', ['markup.inserted'], s.string),
        rule('Markup deleted', ['markup.deleted'], s.invalid),
        rule('Invalid', ['invalid', 'invalid.illegal'], s.invalid, 'underline')
    ];
}

export function buildVsCodeTheme(palette: ForgePalette): VsCodeThemeJson {
    return {
        name: palette.label,
        type: palette.type,
        colors: buildWorkbenchColors(palette),
        tokenColors: buildTokenColors(palette.syntax)
    };
}
