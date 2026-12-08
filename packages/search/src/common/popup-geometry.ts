/** Position and size of the Find in Files popup, remembered between openings. */
export interface PopupBounds {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
}

export interface Viewport {
    readonly width: number;
    readonly height: number;
}

export const MIN_POPUP_WIDTH = 480;
export const MIN_POPUP_HEIGHT = 320;

/** WebStorm opens the popup centered horizontally, in the upper part of the window. */
export function defaultPopupBounds(viewport: Viewport): PopupBounds {
    const width = Math.min(Math.max(MIN_POPUP_WIDTH, Math.round(viewport.width * 0.6)), 1000);
    const height = Math.min(Math.max(MIN_POPUP_HEIGHT, Math.round(viewport.height * 0.7)), 760);
    return clampBounds({ left: Math.round((viewport.width - width) / 2), top: Math.round(viewport.height * 0.1), width, height }, viewport);
}

/** Keeps the popup inside the window and not smaller than the minimum. */
export function clampBounds(bounds: PopupBounds, viewport: Viewport): PopupBounds {
    const width = Math.max(Math.min(bounds.width, viewport.width), Math.min(MIN_POPUP_WIDTH, viewport.width));
    const height = Math.max(Math.min(bounds.height, viewport.height), Math.min(MIN_POPUP_HEIGHT, viewport.height));
    const left = Math.min(Math.max(0, bounds.left), Math.max(0, viewport.width - width));
    const top = Math.min(Math.max(0, bounds.top), Math.max(0, viewport.height - height));
    return { left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height) };
}

export function parseBounds(raw: string | null | undefined): PopupBounds | undefined {
    if (!raw) {
        return undefined;
    }
    try {
        const value: unknown = JSON.parse(raw);
        if (typeof value === 'object' && value !== null) {
            const record = value as Record<string, unknown>;
            const numbers = ['left', 'top', 'width', 'height'].map(key => record[key]);
            if (numbers.every(entry => typeof entry === 'number' && Number.isFinite(entry))) {
                const [left, top, width, height] = numbers as number[];
                return { left, top, width, height };
            }
        }
    } catch {
        // fall through
    }
    return undefined;
}
