import { inject, injectable } from '@theia/core/shared/inversify';
import { ApplicationShell, FrontendApplicationContribution, WidgetManager } from '@theia/core/lib/browser';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { ForgeMark, markOnce } from './startup-marks.js';
import { StartupPerformanceWidget } from './startup-performance-widget.js';

export const ShowStartupPerformance: Command = {
    id: 'forge.showStartupPerformance',
    category: 'Forge',
    label: 'Show Startup Performance'
};

@injectable()
export class PerfContribution implements FrontendApplicationContribution, CommandContribution {

    @inject(WorkspaceService) protected readonly workspaceService!: WorkspaceService;
    @inject(WidgetManager) protected readonly widgetManager!: WidgetManager;
    @inject(ApplicationShell) protected readonly shell!: ApplicationShell;

    initialize(): void {
        markOnce(ForgeMark.FrontendInit);
        this.workspaceService.ready.then(() => markOnce(ForgeMark.WorkspaceReady));
    }

    onStart(): void {
        markOnce(ForgeMark.FrontendStart);
    }

    onDidInitializeLayout(): void {
        markOnce(ForgeMark.LayoutReady);
    }

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(ShowStartupPerformance, {
            execute: async () => {
                const widget = await this.widgetManager.getOrCreateWidget<StartupPerformanceWidget>(StartupPerformanceWidget.ID);
                widget.update();
                if (!widget.isAttached) {
                    await this.shell.addWidget(widget, { area: 'main' });
                }
                await this.shell.activateWidget(widget.id);
            }
        });
    }
}
