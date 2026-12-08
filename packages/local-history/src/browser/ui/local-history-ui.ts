import '../../../src/browser/style/local-history.css';
import type { interfaces } from '@theia/core/shared/inversify';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { MessageService } from '@theia/core/lib/common/message-service';
import { MonacoEditorProvider } from '@theia/monaco/lib/browser/monaco-editor-provider';
import { MonacoWorkspace } from '@theia/monaco/lib/browser/monaco-workspace';
import { historyViewId, LocalHistoryEvents, LocalHistoryServerProvider, LocalHistoryUi } from '../local-history-api.js';
import { LocalHistorySaveTracker } from '../save-tracker.js';
import { HistoryViewServices, LocalHistoryView } from './history-view.js';

/** The lazy part of Local History: the history view in the editor area (one per file). */
export function createLocalHistoryUi(container: interfaces.Container): LocalHistoryUi {
    const shell = container.get(ApplicationShell);
    const tracker = container.get(LocalHistorySaveTracker);
    const services: HistoryViewServices = {
        server: container.get<LocalHistoryServerProvider>(LocalHistoryServerProvider),
        events: container.get<LocalHistoryEvents>(LocalHistoryEvents),
        editorProvider: container.get(MonacoEditorProvider),
        workspace: container.get(MonacoWorkspace),
        messages: container.get(MessageService),
        snapshot: (path, label) => tracker.snapshot([path], label)
    };
    return {
        async open(path: string): Promise<void> {
            const existing = shell.getWidgetById(historyViewId(path));
            if (existing instanceof LocalHistoryView) {
                await shell.activateWidget(existing.id);
                return;
            }
            const view = new LocalHistoryView(path, services);
            await shell.addWidget(view, { area: 'main' });
            await shell.activateWidget(view.id);
            await view.reload();
        }
    };
}
