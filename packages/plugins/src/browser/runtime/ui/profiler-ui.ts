import '../../../../src/browser/runtime/style/plugin-profiler.css';
import type { interfaces } from '@theia/core/shared/inversify';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { MessageService } from '@theia/core/lib/common/message-service';
import type { PluginProfilerSnapshot } from '../../../common/profiler-protocol.js';
import type { PluginProfilerUi } from '../plugins-runtime-contribution.js';
import { ForgePluginProfilerClient } from '../profiler-client.js';
import { ForgePluginProjectEnablement } from '../project-enablement.js';
import { PLUGIN_PROFILER_VIEW_ID, PluginProfilerView } from './profiler-view.js';

/** The lazy part of the Plugin Profiler: its view in the editor area (one per project view). */
export function createPluginProfilerUi(container: interfaces.Container): PluginProfilerUi {
    const shell = container.get(ApplicationShell);
    const services = {
        client: container.get(ForgePluginProfilerClient),
        enablement: container.get(ForgePluginProjectEnablement),
        messages: container.get(MessageService)
    };
    const open = async (): Promise<PluginProfilerView> => {
        const existing = shell.getWidgetById(PLUGIN_PROFILER_VIEW_ID);
        if (existing instanceof PluginProfilerView && !existing.isDisposed) {
            await shell.activateWidget(existing.id);
            return existing;
        }
        const view = new PluginProfilerView(services);
        await shell.addWidget(view, { area: 'main' });
        await shell.activateWidget(view.id);
        return view;
    };
    return {
        async open(): Promise<void> {
            const view = await open();
            await view.refresh();
        },
        async record(seconds: number): Promise<PluginProfilerSnapshot> {
            const view = await open();
            return view.record(seconds);
        }
    };
}
