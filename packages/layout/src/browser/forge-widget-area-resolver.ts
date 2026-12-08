import { inject, injectable } from '@theia/core/shared/inversify';
import { WidgetAreaResolverImpl } from '@theia/core/lib/browser/perspective-service';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { zoneToArea } from '../common/tool-window-model.js';
import { ToolWindowPlacements } from './tool-window-placements.js';

/**
 * Every `ApplicationShell.addWidget` asks this resolver where a widget goes. Tool windows are
 * redirected to the area of their stripe zone (e.g. Outline, which Theia docks right, lands in the
 * left panel as Structure; plugin view containers land on the right). Perspective placements of
 * Theia's PerspectiveService still win, and main-area widgets (editors) are never touched.
 */
@injectable()
export class ForgeWidgetAreaResolver extends WidgetAreaResolverImpl {

    @inject(ToolWindowPlacements) protected readonly placements!: ToolWindowPlacements;

    override resolveArea(widgetId: string, requestedArea: ApplicationShell.Area): ApplicationShell.Area | undefined {
        const perspectiveArea = super.resolveArea(widgetId, requestedArea);
        if (perspectiveArea) {
            return perspectiveArea;
        }
        if (!ApplicationShell.isSideArea(requestedArea)) {
            return undefined;
        }
        const zone = this.placements.zoneOf(this.placements.toolWindowIdOf(widgetId), requestedArea);
        return zone ? zoneToArea(zone) : undefined;
    }
}
