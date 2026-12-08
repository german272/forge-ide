/**
 * Window chrome settings shared by the Electron main process (BrowserWindow options) and the
 * renderer (title bar layout). Pure logic, keyed by `process.platform` values.
 */

export interface Point {
    readonly x: number;
    readonly y: number;
}

/** BrowserWindow options that replace the system title bar with the Forge one. */
export interface WindowChromeOptions {
    readonly frame?: boolean;
    readonly titleBarStyle?: 'hidden';
    readonly trafficLightPosition?: Point;
}

export type TitleBarControls = 'traffic-lights' | 'window-buttons';

/** macOS traffic lights, vertically centred in the 40px header. */
export const TRAFFIC_LIGHT_POSITION: Point = { x: 14, y: 12 };

/** Width of the three traffic lights (12px each, 8px apart). */
const TRAFFIC_LIGHTS_WIDTH = 52;
const TRAFFIC_LIGHTS_GAP_AFTER = 12;

export function titleBarControls(platform: string): TitleBarControls {
    return platform === 'darwin' ? 'traffic-lights' : 'window-buttons';
}

/**
 * macOS keeps the native traffic lights over a hidden title bar; Windows and Linux get a
 * frameless window and the title bar draws its own minimise/maximise/close buttons.
 */
export function forgeWindowChrome(platform: string): WindowChromeOptions {
    return titleBarControls(platform) === 'traffic-lights'
        ? { titleBarStyle: 'hidden', trafficLightPosition: TRAFFIC_LIGHT_POSITION }
        : { frame: false };
}

/** Left inset the title bar keeps free for the traffic lights (0 in full screen, where macOS hides them). */
export function trafficLightInset(fullScreen: boolean): number {
    return fullScreen ? 0 : TRAFFIC_LIGHT_POSITION.x + TRAFFIC_LIGHTS_WIDTH + TRAFFIC_LIGHTS_GAP_AFTER;
}
