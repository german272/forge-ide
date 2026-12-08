/**
 * File mask of the Find in Files popup: comma separated globs, `!` excludes
 * (`*.ts`, `*.css, *.scss`, `!*.spec.ts`).
 */
export interface ParsedFileMask {
    readonly include: string[];
    readonly exclude: string[];
}

export const FILE_MASK_PRESETS: readonly string[] = [
    '*.ts',
    '*.ts, *.tsx',
    '*.js, *.jsx',
    '*.css, *.scss',
    '*.json',
    '*.md',
    '*.html',
    '!*.spec.ts, !*.test.ts'
];

export function parseFileMask(mask: string): ParsedFileMask {
    const include: string[] = [];
    const exclude: string[] = [];
    for (const raw of splitMask(mask)) {
        if (raw.startsWith('!')) {
            const glob = raw.substring(1).trim();
            if (glob) {
                exclude.push(glob);
            }
        } else {
            include.push(raw);
        }
    }
    return { include, exclude };
}

/** Splits on commas and semicolons that are not inside `{…}`. */
function splitMask(mask: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let current = '';
    for (const char of mask) {
        if (char === '{') {
            depth++;
        } else if (char === '}') {
            depth = Math.max(0, depth - 1);
        }
        if ((char === ',' || char === ';') && depth === 0) {
            parts.push(current);
            current = '';
        } else {
            current += char;
        }
    }
    parts.push(current);
    return parts.map(part => part.trim()).filter(part => part.length > 0);
}
