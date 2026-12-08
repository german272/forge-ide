import { formatChord } from './key-chord.js';
import { KeymapEntry, triggerOf } from './keymap-model.js';

function formatKeys(entry: KeymapEntry, platform: 'default' | 'mac'): string {
    if (triggerOf(entry) === 'double-shift') {
        return platform === 'mac' ? '⇧⇧' : 'Shift Shift';
    }
    return formatChord(entry.keys[platform], platform);
}

function cell(text: string): string {
    return text.replace(/\|/g, '\\|');
}

function code(text: string): string {
    // Backticks inside inline code need a longer fence.
    return text.includes('`') ? `\`\` ${text} \`\`` : `\`${text}\``;
}

/** Markdown table of the keymap, embedded in README.md (a unit test keeps it in sync). */
export function renderKeymapTable(entries: readonly KeymapEntry[]): string {
    const lines = [
        '| Action | Windows / Linux | macOS | Command | When | Stage | Notes |',
        '| --- | --- | --- | --- | --- | --- | --- |'
    ];
    for (const entry of entries) {
        const command = [
            code(entry.command) + (entry.args !== undefined ? ` (${code(String(entry.args))})` : ''),
            ...(entry.fallbackCommand !== undefined ? [`fallback ${code(entry.fallbackCommand)}`] : [])
        ].join(', ');
        lines.push('| ' + [
            entry.action,
            code(formatKeys(entry, 'default')),
            code(formatKeys(entry, 'mac')),
            command,
            entry.when !== undefined ? code(entry.when) : '',
            String(entry.stage),
            entry.note ?? ''
        ].map(cell).join(' | ') + ' |');
    }
    return lines.join('\n');
}

export const TABLE_BEGIN = '<!-- keymap-table:begin -->';
export const TABLE_END = '<!-- keymap-table:end -->';
