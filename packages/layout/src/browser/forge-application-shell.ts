import { inject, injectable } from '@theia/core/shared/inversify';
import { BoxPanel, Layout, Panel } from '@theia/core/shared/@lumino/widgets';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { TheiaDockPanel } from '@theia/core/lib/browser/shell/theia-dock-panel';
import { TheiaSplitPanel } from '@theia/core/lib/browser/shell/theia-split-panel';
import { LayoutEvents } from './layout-events.js';

/**
 * WebStorm arrangement of Theia's shell:
 *
 *   ┌──────────────────────── title bar (40px) ───────────────────────┐
 *   │stripe│ left panel │        main area        │ right panel │stripe│
 *   │      ├────────────┴─────── bottom panel ─────┴─────────────┤      │
 *   └─ status strip (terminals) ─┴────────── status bar (24px) ────────┘
 *
 * Differences from Theia's default layout: the bottom panel spans under the side panels (as in
 * WebStorm), the tool window stripes sit at the window edges, and the Forge title bar replaces the
 * top panel. The title bar and stripes are placeholders here; LayoutFrontendContribution puts the
 * actual widgets in them, which keeps the shell free of their dependencies.
 */
@injectable()
export class ForgeApplicationShell extends ApplicationShell {

    @inject(LayoutEvents) protected readonly layoutEvents!: LayoutEvents;

    readonly titleBarHost: Panel = ForgeApplicationShell.createHost('forge-title-bar-host');
    readonly leftStripeHost: Panel = ForgeApplicationShell.createHost('forge-stripe-host-left');
    readonly rightStripeHost: Panel = ForgeApplicationShell.createHost('forge-stripe-host-right');
    /**
     * Left of the status bar, always visible: the terminal strip (stage 3) lives here. Feature packages
     * add their widget with `statusStripHost.addWidget(...)`; empty, it takes no space.
     */
    readonly statusStripHost: Panel = ForgeApplicationShell.createHost('forge-status-strip-host');

    protected static createHost(id: string): Panel {
        const host = new Panel();
        host.id = id;
        host.addClass('forge-shell-host');
        return host;
    }

    protected override createLayout(): Layout {
        const sidesLayout = this.createSplitLayout(
            [this.leftPanelHandler.container, this.mainPanel, this.rightPanelHandler.container],
            [0, 1, 0],
            { orientation: 'horizontal', spacing: 0 }
        );
        const panelForSideAreas = new TheiaSplitPanel({ layout: sidesLayout });
        panelForSideAreas.id = 'theia-left-right-split-panel';

        const bottomLayout = this.createSplitLayout([panelForSideAreas, this.bottomPanel], [1, 0], { orientation: 'vertical', spacing: 0 });
        const panelForBottomArea = new TheiaSplitPanel({ layout: bottomLayout });
        panelForBottomArea.id = 'theia-bottom-split-panel';

        const workbench = new BoxPanel({
            layout: this.createBoxLayout([this.leftStripeHost, panelForBottomArea, this.rightStripeHost], [0, 1, 0], { direction: 'left-to-right', spacing: 0 })
        });
        workbench.id = 'forge-workbench';

        const statusRow = new BoxPanel({
            layout: this.createBoxLayout([this.statusStripHost, this.statusBar], [0, 1], { direction: 'left-to-right', spacing: 0 })
        });
        statusRow.id = 'forge-status-row';

        // Theia's top panel stays in the layout (hidden) because other contributions reach for it.
        return this.createBoxLayout([this.titleBarHost, this.topPanel, workbench, statusRow], [0, 0, 1, 0], { direction: 'top-to-bottom', spacing: 0 });
    }

    protected override expandBottomPanel(): void {
        super.expandBottomPanel();
        this.layoutEvents.firePanelsChanged();
    }

    protected override collapseBottomPanel(): Promise<void> {
        const result = super.collapseBottomPanel();
        this.layoutEvents.firePanelsChanged();
        return result;
    }

    override doToggleMaximized(area: TheiaDockPanel): void {
        super.doToggleMaximized(area);
        if (this.unmaximize) {
            this.fitMaximizedElement();
        }
        this.layoutEvents.firePanelsChanged();
    }

    /** A maximised area covers the editor region only: title bar, stripes and status bar stay visible. */
    protected fitMaximizedElement(): void {
        const style = this.maximizedElement.style;
        const top = this.titleBarHost.node.getBoundingClientRect().bottom;
        const left = this.leftStripeHost.node.getBoundingClientRect().right;
        const right = this.node.ownerDocument.documentElement.clientWidth - this.rightStripeHost.node.getBoundingClientRect().left;
        const bottom = this.statusBar.isVisible ? this.statusBar.node.getBoundingClientRect().height : 0;
        style.top = `${top}px`;
        style.left = `${left}px`;
        style.right = `${Math.max(0, right)}px`;
        style.bottom = `${bottom}px`;
    }
}
