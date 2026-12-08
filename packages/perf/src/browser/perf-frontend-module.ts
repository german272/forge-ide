import { ContainerModule } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution, WidgetFactory } from '@theia/core/lib/browser';
import { CommandContribution } from '@theia/core/lib/common';
import { PerfContribution } from './perf-contribution.js';
import { StartupPerformanceWidget } from './startup-performance-widget.js';

export default new ContainerModule(bind => {
    bind(PerfContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(PerfContribution);
    bind(CommandContribution).toService(PerfContribution);
    bind(StartupPerformanceWidget).toSelf();
    bind(WidgetFactory).toDynamicValue(ctx => ({
        id: StartupPerformanceWidget.ID,
        createWidget: () => ctx.container.get(StartupPerformanceWidget)
    })).inSingletonScope();
});
