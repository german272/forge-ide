import { inject, injectable } from '@theia/core/shared/inversify';
import { Panel } from '@theia/core/shared/@lumino/widgets';
import { SidePanelHandler } from '@theia/core/lib/browser/shell/side-panel-handler';
import { LayoutEvents } from './layout-events.js';

/**
 * Side panel without Theia's activity bar: the vertical tab bar and its menus are hidden, the
 * Forge stripes (outside the side panel) take over. The tab bar itself stays alive, invisible,
 * because SidePanelHandler keeps the current view and the layout data in it.
 */
@injectable()
export class ForgeSidePanelHandler extends SidePanelHandler {

    @inject(LayoutEvents) protected readonly layoutEvents!: LayoutEvents;

    protected override createContainer(): Panel {
        const container = super.createContainer();
        // The parent of the tab bar is the activity bar column (top menu, tabs, bottom menu).
        // Hidden lumino widgets take no space in the BoxLayout of the container.
        this.tabBar.parent?.hide();
        container.addClass('forge-side-panel');
        return container;
    }

    override refresh(): void {
        super.refresh();
        this.layoutEvents.firePanelsChanged();
    }
}
