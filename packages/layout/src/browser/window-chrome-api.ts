/**
 * The part of Theia's Electron preload API (`window.electronTheiaCore`) the title bar uses.
 * Declared locally instead of importing electron-common, so the browser module also loads where
 * the API is absent (then the title bar simply shows no window buttons).
 */
export interface WindowChromeApi {
    minimize(): void;
    maximize(): void;
    unMaximize(): void;
    close(): void;
    isMaximized(): boolean;
    isFullScreen(): boolean;
    onWindowEvent(event: 'maximize' | 'unmaximize' | 'focus', handler: () => void): { dispose(): void };
}

export function getWindowChromeApi(): WindowChromeApi | undefined {
    return (window as unknown as { electronTheiaCore?: WindowChromeApi }).electronTheiaCore;
}
