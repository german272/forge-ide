import type { interfaces } from '@theia/core/shared/inversify';
import { WindowService } from '@theia/core/lib/browser/window/window-service';
import { ApplicationServer } from '@theia/core/lib/common/application-protocol';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import { ProgressService } from '@theia/core/lib/common/progress-service';
import { QuickInputService } from '@theia/core/lib/common/quick-pick-service';
import { FileDialogService } from '@theia/filesystem/lib/browser/file-dialog/file-dialog-service';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { HostedPluginSupport } from '@theia/plugin-ext/lib/hosted/browser/hosted-plugin';
import { HostedPluginWatcher } from '@theia/plugin-ext/lib/hosted/browser/hosted-plugin-watcher';
import { HostedPluginServer, PluginServer } from '@theia/plugin-ext/lib/common/plugin-protocol';
import { VSXEnvironment } from '@theia/vsx-registry/lib/common/vsx-environment';
import { VSXRegistryService } from '@theia/vsx-registry/lib/common/vsx-registry-service';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import type { PluginsWindowServer } from '../../../common/window/plugins-window-protocol.js';
import { PluginProfilerClient, PluginProjectEnablement } from '../../plugins-api.js';
import { PluginsWindowServerProxy } from '../plugins-window-api.js';

/** Theia and Forge services the Plugins window uses; the runtime half's services are optional. */
export interface PluginsServices {
    readonly support: HostedPluginSupport;
    readonly hostedServer: HostedPluginServer;
    readonly pluginServer: PluginServer;
    readonly watcher: HostedPluginWatcher;
    readonly registry: VSXRegistryService | undefined;
    readonly vsxEnvironment: VSXEnvironment | undefined;
    readonly appServer: ApplicationServer;
    readonly windowServer: PluginsWindowServer;
    readonly messages: MessageService;
    readonly progress: ProgressService;
    readonly fileDialog: FileDialogService;
    readonly windowService: WindowService;
    readonly commands: CommandRegistry;
    readonly quickInput: QuickInputService;
    readonly workspace: WorkspaceService;
    readonly files: FileService;
    /** Bound by the runtime half (per-project enablement); undefined → per-project actions are hidden. */
    readonly enablement: PluginProjectEnablement | undefined;
    readonly profiler: PluginProfilerClient | undefined;
    readonly container: interfaces.Container;
}

function optional<T>(container: interfaces.Container, id: interfaces.ServiceIdentifier<T>): T | undefined {
    try {
        return container.isBound(id) ? container.get<T>(id) : undefined;
    } catch (error) {
        console.warn('Forge Plugins: an optional service failed to resolve', error);
        return undefined;
    }
}

export function resolvePluginsServices(container: interfaces.Container): PluginsServices {
    return {
        support: container.get(HostedPluginSupport),
        hostedServer: container.get<HostedPluginServer>(HostedPluginServer),
        pluginServer: container.get<PluginServer>(PluginServer),
        watcher: container.get(HostedPluginWatcher),
        registry: optional<VSXRegistryService>(container, VSXRegistryService),
        vsxEnvironment: optional<VSXEnvironment>(container, VSXEnvironment),
        appServer: container.get<ApplicationServer>(ApplicationServer),
        windowServer: container.get<PluginsWindowServer>(PluginsWindowServerProxy),
        messages: container.get(MessageService),
        progress: container.get(ProgressService),
        fileDialog: container.get<FileDialogService>(FileDialogService),
        windowService: container.get<WindowService>(WindowService),
        commands: container.get(CommandRegistry),
        quickInput: container.get<QuickInputService>(QuickInputService),
        workspace: container.get(WorkspaceService),
        files: container.get(FileService),
        enablement: optional<PluginProjectEnablement>(container, PluginProjectEnablement),
        profiler: optional<PluginProfilerClient>(container, PluginProfilerClient),
        container
    };
}
