import { inject, injectable } from '@theia/core/shared/inversify';
import { Widget } from '@theia/core/shared/@lumino/widgets';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { TabBarToolbarContribution, TabBarToolbarRegistry } from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { Command, CommandContribution, CommandRegistry, CommandService } from '@theia/core/lib/common/command';
import { MenuContribution, MenuModelRegistry } from '@theia/core/lib/common/menu';
import { ForgeCommands } from '@forge/core';
import { STRIPE_ZONES, StripeZone } from '../common/tool-window-model.js';
import { toolWindowIdFromArgs } from '../common/tool-window-utils.js';
import { BreadcrumbsStatus } from './breadcrumbs-status.js';
import { ForgeApplicationShell } from './forge-application-shell.js';
import { ForgeTitleBar } from './title-bar-widget.js';
import { STRIPE_CONTEXT_MENU, ToolWindowManager } from './tool-window-manager.js';
import { ToolWindowPlacements } from './tool-window-placements.js';
import { ToolWindowStripeFactory } from './tool-window-stripe.js';

/** Theia's quick file open; Search Everywhere delegates to it until stage 2. */
export const QUICK_FILE_OPEN_COMMAND = 'file-search.openFile';

export namespace LayoutCommands {
    export const HIDE_TOOL_WINDOW: Command = { id: 'forge.toolWindow.hide', label: 'Hide' };
    export const TOGGLE_MAXIMIZED_TOOL_WINDOW: Command = { id: 'forge.toolWindow.toggleMaximized', label: 'Maximize' };
    const ZONE_LABELS: Record<StripeZone, string> = {
        leftTop: 'Left Top',
        leftBottom: 'Left Bottom',
        rightTop: 'Right Top',
        rightBottom: 'Right Bottom'
    };
    export function moveTo(zone: StripeZone): Command {
        return { id: `forge.toolWindow.moveTo.${zone}`, label: `Move to ${ZONE_LABELS[zone]}` };
    }
}

/**
 * Wires the Forge shell: mounts the title bar and stripes, implements the ForgeCommands for tool
 * windows (keys are bound by @forge/keymap), adds the tool window header buttons and applies the
 * WebStorm default layout on a fresh profile.
 */
@injectable()
export class LayoutFrontendContribution implements FrontendApplicationContribution, CommandContribution, MenuContribution, TabBarToolbarContribution {

    @inject(ApplicationShell) protected readonly shell!: ApplicationShell;
    @inject(ToolWindowManager) protected readonly manager!: ToolWindowManager;
    @inject(ToolWindowPlacements) protected readonly placements!: ToolWindowPlacements;
    @inject(ForgeTitleBar) protected readonly titleBar!: ForgeTitleBar;
    @inject(ToolWindowStripeFactory) protected readonly stripeFactory!: ToolWindowStripeFactory;
    @inject(BreadcrumbsStatus) protected readonly breadcrumbs!: BreadcrumbsStatus;
    @inject(CommandService) protected readonly commandService!: CommandService;

    protected freshLayout = false;

    initialize(): void {
        // Not awaited: the stored placement is only needed once the layout is restored.
        this.placements.load();
    }

    onStart(): void {
        if (this.shell instanceof ForgeApplicationShell) {
            this.shell.titleBarHost.addWidget(this.titleBar);
            this.shell.leftStripeHost.addWidget(this.stripeFactory('left'));
            this.shell.rightStripeHost.addWidget(this.stripeFactory('right'));
        } else {
            console.warn('Forge: ApplicationShell is not the Forge shell, the title bar and stripes are not shown');
        }
        this.manager.start();
        this.breadcrumbs.start();
    }

    /** Called by Theia only when there is no stored layout (fresh profile or new workspace). */
    initializeLayout(): void {
        this.freshLayout = true;
    }

    onDidInitializeLayout(): void {
        // Not awaited so the window is revealed without waiting for it.
        this.arrangeLayout().catch(error => console.error('Forge: could not arrange the tool windows', error));
    }

    protected async arrangeLayout(): Promise<void> {
        await this.placements.load();
        if (this.freshLayout) {
            await this.manager.applyDefaultLayout();
        }
        await this.manager.reconcile();
    }

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand({ id: ForgeCommands.TOGGLE_TOOL_WINDOW, label: 'Toggle Tool Window' }, {
            execute: (...args: unknown[]) => {
                const id = toolWindowIdFromArgs(args);
                if (id) {
                    this.manager.toggle(id, 'command');
                }
            },
            // Ids of later stages (git-log, find, run) have no window yet: their keys do nothing.
            isEnabled: (...args: unknown[]) => {
                const id = toolWindowIdFromArgs(args);
                return !!id && this.manager.has(id);
            }
        });
        registry.registerCommand({ id: ForgeCommands.HIDE_ALL_TOOL_WINDOWS, category: 'View', label: 'Hide All Tool Windows' }, {
            execute: () => this.manager.hideAll()
        });
        registry.registerCommand({ id: ForgeCommands.FOCUS_EDITOR, category: 'View', label: 'Focus Editor' }, {
            execute: () => this.manager.focusEditor()
        });
        registry.registerCommand({ id: ForgeCommands.SEARCH_EVERYWHERE, label: 'Search Everywhere' }, {
            execute: () => this.commandService.executeCommand(QUICK_FILE_OPEN_COMMAND)
        });
        registry.registerCommand(LayoutCommands.HIDE_TOOL_WINDOW, {
            // From a tool window header the argument is the widget, from the stripe menu the tool window id.
            execute: (arg?: unknown) => typeof arg === 'string' ? this.manager.hide(arg) : this.manager.hideWidget(arg instanceof Widget ? arg : undefined),
            isVisible: (arg?: unknown) => typeof arg === 'string' ? this.manager.isVisible(arg) : this.isInSideArea(arg)
        });
        registry.registerCommand(LayoutCommands.TOGGLE_MAXIMIZED_TOOL_WINDOW, {
            execute: (arg?: unknown) => {
                if (arg instanceof Widget) {
                    this.shell.toggleMaximized(arg);
                }
            },
            isVisible: (arg?: unknown) => arg instanceof Widget && this.shell.getAreaFor(arg) === 'bottom'
        });
        for (const zone of STRIPE_ZONES) {
            registry.registerCommand(LayoutCommands.moveTo(zone), {
                execute: (arg?: unknown) => {
                    if (typeof arg === 'string') {
                        this.manager.moveToEnd(arg, zone);
                    }
                },
                isEnabled: (arg?: unknown) => typeof arg === 'string' && this.manager.zoneOf(arg) !== zone,
                isVisible: (arg?: unknown) => typeof arg === 'string'
            });
        }
    }

    registerMenus(menus: MenuModelRegistry): void {
        STRIPE_ZONES.forEach((zone, index) => menus.registerMenuAction([...STRIPE_CONTEXT_MENU, '1_move'], {
            commandId: LayoutCommands.moveTo(zone).id,
            order: String(index)
        }));
        menus.registerMenuAction([...STRIPE_CONTEXT_MENU, '2_hide'], { commandId: LayoutCommands.HIDE_TOOL_WINDOW.id });
    }

    registerToolbarItems(registry: TabBarToolbarRegistry): void {
        // High priorities keep these two at the right end of the header, after the view's own actions.
        registry.registerItem({
            id: LayoutCommands.TOGGLE_MAXIMIZED_TOOL_WINDOW.id,
            command: LayoutCommands.TOGGLE_MAXIMIZED_TOOL_WINDOW.id,
            icon: 'forge-icon forge-icon-maximize',
            tooltip: 'Maximize',
            priority: 10_000
        });
        registry.registerItem({
            id: LayoutCommands.HIDE_TOOL_WINDOW.id,
            command: LayoutCommands.HIDE_TOOL_WINDOW.id,
            icon: 'forge-icon forge-icon-minimize',
            tooltip: 'Hide',
            priority: 10_001
        });
    }

    protected isInSideArea(arg: unknown): boolean {
        if (!(arg instanceof Widget)) {
            return false;
        }
        const area = this.shell.getAreaFor(arg);
        return area === 'left' || area === 'right' || area === 'bottom';
    }
}
