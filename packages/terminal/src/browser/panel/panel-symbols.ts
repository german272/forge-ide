import type { MenuPath } from '@theia/core/lib/common/menu';
import type { ForgeTerminalService } from '../terminal-service-api.js';

/**
 * The terminal service, resolved on first use. The service injects the panel controller, so the
 * panel side must not inject the service eagerly (that would be a construction cycle).
 */
export const LazyTerminalService = Symbol('LazyTerminalService');
export type LazyTerminalService = () => ForgeTerminalService;

export const PANEL_TAB_CONTEXT_MENU: MenuPath = ['forge-terminal-panel-tab-context'];
export const PANEL_PANE_CONTEXT_MENU: MenuPath = ['forge-terminal-panel-pane-context'];

/** Commands used only by the panel's own menus (not bound to keys). */
export namespace PanelCommandIds {
    export const CLOSE_SESSION = 'forge.terminal.panel.closeSession';
    export const RESTART_SESSION = 'forge.terminal.panel.restartSession';
}

/** Theia's maximize marker on a dock panel (application-shell MAXIMIZED_CLASS). */
export const THEIA_MAXIMIZED_CLASS = 'theia-maximized';

/** Returns the (singleton) panel widget, creating it on first call. */
export const TerminalPanelWidgetFactory = Symbol('TerminalPanelWidgetFactory');
