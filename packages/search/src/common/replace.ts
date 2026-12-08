import type { TextOccurrence } from './text-search.js';

/**
 * Text that replaces one occurrence. Without regex mode the template is literal. In regex mode
 * (JetBrains and VS Code syntax): `$1`…`$99` groups, `$0` / `$&` the whole match, `${name}` and
 * `$<name>` named groups, `$$` a dollar sign, and `\n`, `\t`, `\\` escapes.
 */
export function expandReplacement(template: string, occurrence: Pick<TextOccurrence, 'groups' | 'named'>, regex: boolean): string {
    if (!regex) {
        return template;
    }
    let result = '';
    for (let index = 0; index < template.length; index++) {
        const char = template.charAt(index);
        const next = template.charAt(index + 1);
        if (char === '\\' && index + 1 < template.length) {
            index++;
            result += next === 'n' ? '\n' : next === 't' ? '\t' : next === 'r' ? '\r' : next;
            continue;
        }
        if (char !== '$' || index + 1 >= template.length) {
            result += char;
            continue;
        }
        if (next === '$') {
            result += '$';
            index++;
        } else if (next === '&') {
            result += occurrence.groups[0] ?? '';
            index++;
        } else if (/\d/.test(next)) {
            // Two digits when that group exists ($12), otherwise one ($1 followed by "2").
            const two = template.substring(index + 1, index + 3);
            if (/^\d\d$/.test(two) && Number(two) < occurrence.groups.length) {
                result += occurrence.groups[Number(two)] ?? '';
                index += 2;
            } else if (Number(next) < occurrence.groups.length) {
                result += occurrence.groups[Number(next)] ?? '';
                index++;
            } else {
                result += char;
            }
        } else if (next === '{' || next === '<') {
            const close = template.indexOf(next === '{' ? '}' : '>', index + 2);
            const name = close === -1 ? '' : template.substring(index + 2, close);
            if (name && /^\d+$/.test(name)) {
                result += occurrence.groups[Number(name)] ?? '';
                index = close;
            } else if (name && occurrence.named && name in occurrence.named) {
                result += occurrence.named[name] ?? '';
                index = close;
            } else {
                result += char;
            }
        } else {
            result += char;
        }
    }
    return result;
}

export interface OffsetEdit {
    readonly start: number;
    readonly end: number;
    readonly text: string;
}

export function replacementEdits(occurrences: readonly TextOccurrence[], template: string, regex: boolean): OffsetEdit[] {
    return occurrences.map(occurrence => ({ start: occurrence.start, end: occurrence.end, text: expandReplacement(template, occurrence, regex) }));
}

/** Applies non-overlapping edits sorted by offset. */
export function applyOffsetEdits(text: string, edits: readonly OffsetEdit[]): string {
    let result = '';
    let position = 0;
    for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
        result += text.substring(position, edit.start) + edit.text;
        position = edit.end;
    }
    return result + text.substring(position);
}
