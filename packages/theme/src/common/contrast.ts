/** WCAG 2.x contrast helpers for `#RRGGBB` / `#RRGGBBAA` colours (alpha is ignored). */

export interface Rgb {
    readonly r: number;
    readonly g: number;
    readonly b: number;
}

export function parseHex(hex: string): Rgb {
    const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(hex);
    if (!match) {
        throw new Error(`Not a #RRGGBB colour: ${hex}`);
    }
    const value = parseInt(match[1], 16);
    return { r: (value >> 16) & 0xff, g: (value >> 8) & 0xff, b: value & 0xff };
}

function channel(value: number): number {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(hex: string): number {
    const { r, g, b } = parseHex(hex);
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(foreground: string, background: string): number {
    const a = relativeLuminance(foreground);
    const b = relativeLuminance(background);
    const [light, dark] = a > b ? [a, b] : [b, a];
    return (light + 0.05) / (dark + 0.05);
}
