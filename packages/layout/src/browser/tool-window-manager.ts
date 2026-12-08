import { inject, injectable } from '@theia/core/shared/inversify';
import { TabBar, Title, Widget } from '@theia/core/shared/@lumino/widgets';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { ContextMenuRenderer } from '@theia/core/lib/browser/context-menu-renderer';
import { KeybindingRegistry } from '@theia/core/lib/browser/keybinding';
import { DisposableCollection, Disposable } from '@theia/core/lib/common/disposable';
import { MenuPath } from '@theia/core/lib/common/menu';
import { ForgeCommands, ForgeInteractionMark, ToolWindowId, ToolWindowToggleDetail } from '@forge/core';
import { DockArea, STRIPE_ZONES, StripeZone, ToolWindowPlacement, ZoneLists, zoneToArea } from '../common/tool-window-model.js';
import { bottomTabsView, keybindingTargetsToolWindow } from '../common/tool-window-utils.js';
import { HotkeyLabels } from './hotkey-labels.js';
import { LayoutEvents } from './layout-events.js';
import { ToolWindowPlacements } from './tool-window-placements.js';
import { ToolWindowRegistry } from './tool-window-registry.js';
import { StripeActions, StripeItem, ToolWindowViewModel } from './tool-window-view-model.js';

export const STRIPE_CONTEXT_MENU: MenuPath = ['forge-stripe-context-menu'];

const SIDE_AREAS: readonly DockArea[] = ['left', 'right', 'bottom'];
const FOREIGN_TAB_CLASS = 'forge-foreign-tool-window-tab';
const DYNAMIC_ORDER_BASE = 1000;
const DEFAULT_DYNAMIC_ICON = 'codicon codicon-window';

interface SideWidget {
    readonly widget: Widget;
    readonly area: DockArea;
}

interface ToolWindowInfo {
    readonly label: string;
    readonly iconClass: string;
}

export type ToggleSource = 'button' | 'command';

function setTitleClass(title: Title<Widget>, className: string, enabled: boolean): void {
    const classes = title.className.split(/\s+/).filter(name => name.length > 0);
    if (classes.includes(className) === enabled) {
        return;
    }
    title.className = (enabled ? [...classes, className] : classes.filter(name => name !== className)).join(' ');
}

/**
 * Theia adapter of the tool window model: opens, hides and moves tool windows in the
 * ApplicationShell, and feeds the stripes (ToolWindowViewModel) with buttons and their state.
 *
 * A tool window is shown when one of its widgets is visible: the current view of an expanded side
 * panel, or the current tab of the expanded bottom panel. The bottom panel shows one tool window
 * at a time; tabs of other tool windows are hidden with a CSS class, so its tab bar works as a
 * WebStorm tool window header ("Terminal: [tab] [tab] … — ⤢").
 */
@injectable()
export class ToolWindowManager implements StripeActions {

    @inject(ApplicationShell) protected readonly shell!: ApplicationShell;
    @inject(ToolWindowRegistry) protected readonly registry!: ToolWindowRegistry;
    @inject(ToolWindowPlacements) protected readonly placements!: ToolWindowPlacements;
    @inject(ToolWindowViewModel) protected readonly viewModel!: ToolWindowViewModel;
    @inject(LayoutEvents) protected readonly layoutEvents!: LayoutEvents;
    @inject(HotkeyLabels) protected readonly hotkeys!: HotkeyLabels;
    @inject(KeybindingRegistry) protected readonly keybindings!: KeybindingRegistry;
    @inject(ContextMenuRenderer) protected readonly contextMenuRenderer!: ContextMenuRenderer;

    protected readonly toDispose = new DisposableCollection();
    protected readonly lastActive = new Map<string, Widget>();
    protected readonly tooltips = new Map<string, string>();
    protected readonly titleWatched = new Set<Widget>();
    protected readonly tabBarsWatched = new WeakSet<TabBar<Widget>>();
    protected updateScheduled = false;

    /** Subscribes to the shell; called once from `onStart`. */
    start(): void {
        this.viewModel.setActions(this);
        const schedule = () => this.scheduleUpdate();
        this.toDispose.pushAll([
            this.shell.onDidAddWidget(schedule),
            this.shell.onDidRemoveWidget(widget => {
                this.unwatchTitle(widget);
                schedule();
            }),
            this.shell.onDidChangeCurrentWidget(schedule),
            this.shell.onDidChangeActiveWidget(({ newValue }) => {
                this.rememberActive(newValue ?? undefined);
                schedule();
            }),
            this.layoutEvents.onDidChangePanels(schedule),
            this.placements.onDidChange(schedule),
            this.keybindings.onKeybindingsChanged(() => {
                this.tooltips.clear();
                schedule();
            }),
            Disposable.create(() => this.titleWatched.forEach(widget => this.unwatchTitle(widget)))
        ]);
        this.scheduleUpdate();
    }

    // ---------------------------------------------------------------- queries

    /** Registered tool windows plus a dynamic one for every unregistered widget docked to a side area. */
    has(id: string): boolean {
        return !!this.registry.get(id) || this.attachedWidgets(id).length > 0;
    }

    isVisible(id: string): boolean {
        return this.attachedWidgets(id).some(widget => widget.isVisible);
    }

    zoneOf(id: string): StripeZone | undefined {
        const attached = this.sideWidgets().find(entry => this.toolWindowIdOf(entry.widget) === id);
        return this.placements.zoneOf(id, attached?.area);
    }

    toolWindowIdOf(widget: Widget): string {
        return this.placements.toolWindowIdOf(widget.id);
    }

    /** The tool window a widget (or a part inside it) belongs to, if it is docked to a side area. */
    toolWindowOfWidget(widget: Widget | undefined): string | undefined {
        const owner = widget && this.sideWidgetContaining(widget);
        return owner ? this.toolWindowIdOf(owner) : undefined;
    }

    protected sideWidgets(): SideWidget[] {
        return SIDE_AREAS.flatMap(area => this.shell.getWidgets(area).map(widget => ({ widget, area })));
    }

    protected attachedWidgets(id: string): Widget[] {
        return this.sideWidgets().filter(entry => this.toolWindowIdOf(entry.widget) === id).map(entry => entry.widget);
    }

    protected sideWidgetContaining(widget: Widget): Widget | undefined {
        return this.sideWidgets().find(entry => entry.widget === widget || entry.widget.node.contains(widget.node))?.widget;
    }

    /** The widget to show for a tool window: the visible one, else the one used last, else the newest. */
    protected primaryWidget(id: string): Widget | undefined {
        const attached = this.attachedWidgets(id);
        const visible = attached.find(widget => widget.isVisible);
        if (visible) {
            return visible;
        }
        const last = this.lastActive.get(id);
        if (last && attached.includes(last)) {
            return last;
        }
        return attached[attached.length - 1];
    }

    protected isFocused(widget: Widget): boolean {
        const focused = widget.node.ownerDocument.activeElement;
        return (!!focused && widget.node.contains(focused)) || this.shell.activeWidget === widget;
    }

    protected rememberActive(widget: Widget | undefined): void {
        const owner = widget && this.sideWidgetContaining(widget);
        if (owner) {
            this.lastActive.set(this.toolWindowIdOf(owner), owner);
        }
    }

    protected infoOf(id: string, widget: Widget | undefined): ToolWindowInfo {
        const descriptor = this.registry.get(id);
        if (descriptor) {
            return { label: descriptor.label, iconClass: descriptor.iconClass };
        }
        return {
            label: widget?.title.label || widget?.title.caption || id,
            iconClass: widget?.title.iconClass || DEFAULT_DYNAMIC_ICON
        };
    }

    protected collectPlacements(): { windows: ToolWindowPlacement[]; widgets: Map<string, Widget> } {
        const windows: ToolWindowPlacement[] = this.registry.getAll()
            .map(descriptor => ({ id: descriptor.id, defaultZone: descriptor.defaultZone, order: descriptor.order }));
        const widgets = new Map<string, Widget>();
        let dynamicIndex = 0;
        for (const { widget, area } of this.sideWidgets()) {
            const id = this.toolWindowIdOf(widget);
            if (!widgets.has(id)) {
                widgets.set(id, widget);
            }
            if (!this.registry.get(id) && !windows.some(window => window.id === id)) {
                windows.push({ id, defaultZone: this.placements.zoneOf(id, area) ?? 'rightTop', order: DYNAMIC_ORDER_BASE + dynamicIndex++ });
            }
        }
        return { windows, widgets };
    }

    /** Buttons per zone as the stripes show them. */
    arranged(): ZoneLists {
        return this.placements.arrange(this.collectPlacements().windows);
    }

    // ---------------------------------------------------------------- actions

    /**
     * WebStorm semantics. A stripe click hides a visible window. The hotkey hides it only when it
     * has focus; a visible but unfocused window gets focus instead.
     */
    toggle(id: string, source: ToggleSource = 'button'): void {
        // Start of the show / hide measures of feature packages (e.g. forge:terminal-panel-open).
        const detail: ToolWindowToggleDetail = { id, source };
        performance.mark(ForgeInteractionMark.ToolWindowToggle, { detail });
        this.doToggle(id, source).catch(error => console.error(`Forge: could not toggle tool window '${id}'`, error));
    }

    protected async doToggle(id: string, source: ToggleSource): Promise<void> {
        const visible = this.attachedWidgets(id).find(widget => widget.isVisible);
        if (visible && (source === 'button' || this.isFocused(visible))) {
            await this.hide(id);
        } else {
            await this.show(id, true);
        }
    }

    /** Opens the tool window in the area of its zone; with `focus`, also moves focus into it. */
    async show(id: string, focus: boolean): Promise<Widget | undefined> {
        let widget = this.primaryWidget(id);
        if (!widget) {
            widget = await this.registry.get(id)?.open();
        }
        if (!widget || widget.isDisposed) {
            return undefined;
        }
        const zone = this.placements.zoneOf(id, this.shell.getAreaFor(widget) ?? 'right');
        if (zone) {
            const area = zoneToArea(zone);
            if (this.shell.getAreaFor(widget) !== area) {
                await this.shell.addWidget(widget, { area });
            }
        }
        return focus ? this.shell.activateWidget(widget.id) : this.shell.revealWidget(widget.id);
    }

    async hide(id: string): Promise<void> {
        const areas = new Set(this.attachedWidgets(id).filter(widget => widget.isVisible).map(widget => this.shell.getAreaFor(widget)));
        for (const area of areas) {
            if (area === 'left' || area === 'right' || area === 'bottom') {
                await this.shell.collapsePanel(area);
            }
        }
        await this.focusEditor();
    }

    /** Hides the tool window a widget belongs to (the "—" button in a tool window header). */
    async hideWidget(widget: Widget | undefined): Promise<void> {
        const area = widget && this.shell.getAreaFor(widget);
        if (area === 'left' || area === 'right' || area === 'bottom') {
            await this.shell.collapsePanel(area);
            await this.focusEditor();
        }
    }

    async hideAll(): Promise<void> {
        for (const area of SIDE_AREAS) {
            await this.shell.collapsePanel(area);
        }
        await this.focusEditor();
    }

    async focusEditor(): Promise<void> {
        const editor = this.shell.getCurrentWidget('main') ?? this.shell.getWidgets('main')[0];
        if (editor) {
            await this.shell.activateWidget(editor.id);
        } else {
            const focused = this.shell.node.ownerDocument.activeElement;
            if (focused instanceof HTMLElement) {
                focused.blur();
            }
        }
    }

    move(id: string, zone: StripeZone, index: number): void {
        this.doMove(id, zone, index).catch(error => console.error(`Forge: could not move tool window '${id}'`, error));
    }

    /** Appends to the end of a zone (context menu "Move to"). */
    moveToEnd(id: string, zone: StripeZone): void {
        this.move(id, zone, this.arranged()[zone].filter(entry => entry !== id).length);
    }

    protected async doMove(id: string, zone: StripeZone, index: number): Promise<void> {
        this.placements.move(this.arranged(), id, zone, index);
        const area = zoneToArea(zone);
        for (const widget of this.attachedWidgets(id)) {
            const oldArea = this.shell.getAreaFor(widget);
            if (oldArea === area) {
                continue;
            }
            const wasVisible = widget.isVisible;
            await this.shell.addWidget(widget, { area });
            if (wasVisible) {
                if (oldArea === 'left' || oldArea === 'right' || oldArea === 'bottom') {
                    await this.shell.collapsePanel(oldArea);
                }
                await this.shell.revealWidget(widget.id);
            }
        }
        this.scheduleUpdate();
    }

    showContextMenu(id: string, anchor: { x: number; y: number }, target: HTMLElement): void {
        this.contextMenuRenderer.render({ menuPath: STRIPE_CONTEXT_MENU, anchor, args: [id], context: target });
    }

    /**
     * Docks every tool window widget to the area of its zone. Needed after a layout restore that
     * predates the stored placement, or a layout saved by plain Theia.
     */
    async reconcile(): Promise<void> {
        for (const { widget, area } of this.sideWidgets()) {
            const zone = this.placements.zoneOf(this.toolWindowIdOf(widget), area);
            const target = zone && zoneToArea(zone);
            if (target && target !== area) {
                await this.shell.addWidget(widget, { area: target });
            }
        }
        this.scheduleUpdate();
    }

    /**
     * WebStorm defaults on a fresh profile: Project open on the left, everything else hidden, and
     * no buttons for Theia views nobody asked for (search, debug, extensions…): the right stripe
     * starts empty. Those views get a button again once opened (View menu, commands, hotkeys).
     */
    async applyDefaultLayout(): Promise<void> {
        for (const { widget } of this.sideWidgets()) {
            if (!this.registry.findOwner(widget.id)) {
                await this.shell.closeWidget(widget.id);
            }
        }
        await this.shell.collapsePanel('right');
        await this.shell.collapsePanel('bottom');
        await this.show(ToolWindowId.PROJECT, false);
    }

    // ---------------------------------------------------------------- rendering

    scheduleUpdate(): void {
        if (this.updateScheduled) {
            return;
        }
        this.updateScheduled = true;
        requestAnimationFrame(() => {
            this.updateScheduled = false;
            this.update();
        });
    }

    protected update(): void {
        const { windows, widgets } = this.collectPlacements();
        const zones = this.placements.arrange(windows);
        const snapshot = {} as Record<StripeZone, StripeItem[]>;
        for (const zone of STRIPE_ZONES) {
            snapshot[zone] = zones[zone].map(id => {
                const info = this.infoOf(id, widgets.get(id));
                return { id, label: info.label, iconClass: info.iconClass, tooltip: this.tooltipOf(id, info.label), active: this.isVisible(id) };
            });
        }
        this.viewModel.update(snapshot);
        this.updateBottomTabs();
        widgets.forEach(widget => this.watchTitle(widget));
    }

    protected tooltipOf(id: string, label: string): string {
        const key = `${id}\n${label}`;
        let tooltip = this.tooltips.get(key);
        if (tooltip === undefined) {
            tooltip = this.hotkeys.tooltip(label, ForgeCommands.TOGGLE_TOOL_WINDOW, args => keybindingTargetsToolWindow(args, id));
            this.tooltips.set(key, tooltip);
        }
        return tooltip;
    }

    protected updateBottomTabs(): void {
        for (const tabBar of this.shell.bottomAreaTabBars) {
            if (!this.tabBarsWatched.has(tabBar)) {
                this.tabBarsWatched.add(tabBar);
                tabBar.currentChanged.connect(() => this.scheduleUpdate());
                tabBar.addClass('forge-tool-window-header');
            }
            const titles = tabBar.titles;
            const view = bottomTabsView(titles.map(title => this.toolWindowIdOf(title.owner)), tabBar.currentIndex);
            titles.forEach((title, index) => setTitleClass(title, FOREIGN_TAB_CLASS, view.foreign[index]));
            const current = tabBar.currentTitle;
            const label = current ? this.infoOf(this.toolWindowIdOf(current.owner), current.owner).label : '';
            if (tabBar.node.dataset.forgeToolWindow !== label) {
                tabBar.node.dataset.forgeToolWindow = label;
            }
            tabBar.toggleClass('forge-tool-window-single', view.single);
        }
    }

    protected watchTitle(widget: Widget): void {
        if (!this.titleWatched.has(widget)) {
            this.titleWatched.add(widget);
            widget.title.changed.connect(this.onTitleChanged, this);
        }
    }

    protected unwatchTitle(widget: Widget): void {
        if (this.titleWatched.delete(widget)) {
            widget.title.changed.disconnect(this.onTitleChanged, this);
        }
    }

    protected onTitleChanged(): void {
        this.scheduleUpdate();
    }
}
