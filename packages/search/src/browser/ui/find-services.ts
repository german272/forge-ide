import { interfaces } from '@theia/core/shared/inversify';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { LabelProvider } from '@theia/core/lib/browser/label-provider';
import { PreferenceService } from '@theia/core/lib/common/preferences';
import { MessageService } from '@theia/core/lib/common/message-service';
import { EditorManager } from '@theia/editor/lib/browser/editor-manager';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { MonacoEditorProvider } from '@theia/monaco/lib/browser/monaco-editor-provider';
import { MonacoTextModelService } from '@theia/monaco/lib/browser/monaco-text-model-service';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { WorkspaceSearchFilterService } from '@theia/workspace/lib/browser/workspace-search-filter-service';
import { ToolWindowManager } from '@forge/layout/lib/browser/tool-window-manager';
import { ToolWindowRegistry } from '@forge/layout/lib/browser/tool-window-registry';
import { ForgeSearchServer } from '../../common/search-protocol.js';
import { ForgeSearchClientImpl } from '../forge-search-client.js';
import { RecentFilesTracker } from '../recent-files-tracker.js';

/** Theia services the lazily loaded UI uses, resolved once on first use. */
export interface FindServices {
    readonly editorManager: EditorManager;
    readonly textModelService: MonacoTextModelService;
    readonly editorProvider: MonacoEditorProvider;
    readonly workspaceService: WorkspaceService;
    readonly filterService: WorkspaceSearchFilterService;
    readonly preferences: PreferenceService;
    readonly fileService: FileService;
    readonly shell: ApplicationShell;
    readonly labelProvider: LabelProvider;
    readonly messages: MessageService;
    readonly toolWindowRegistry: ToolWindowRegistry;
    readonly toolWindows: ToolWindowManager;
    readonly server: ForgeSearchServer;
    readonly client: ForgeSearchClientImpl;
    readonly recentFiles: RecentFilesTracker;
}

export function resolveFindServices(container: interfaces.Container): FindServices {
    return {
        editorManager: container.get(EditorManager),
        textModelService: container.get(MonacoTextModelService),
        editorProvider: container.get(MonacoEditorProvider),
        workspaceService: container.get(WorkspaceService),
        filterService: container.get(WorkspaceSearchFilterService),
        preferences: container.get<PreferenceService>(PreferenceService),
        fileService: container.get(FileService),
        shell: container.get(ApplicationShell),
        labelProvider: container.get(LabelProvider),
        messages: container.get(MessageService),
        toolWindowRegistry: container.get(ToolWindowRegistry),
        toolWindows: container.get(ToolWindowManager),
        server: container.get<ForgeSearchServer>(ForgeSearchServer),
        client: container.get(ForgeSearchClientImpl),
        recentFiles: container.get(RecentFilesTracker)
    };
}
