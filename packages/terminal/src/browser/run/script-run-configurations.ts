import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { StorageService } from '@theia/core/lib/browser/storage-service';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { RunConfiguration, RunConfigurationProvider } from '@forge/layout/lib/browser/run-configurations';
import { togglePin } from '../../common/panel-state.js';
import { defaultScriptId, scriptFile } from '../../common/run-scripts.js';
import { ForgeTerminalService } from '../terminal-service-api.js';

const SELECTED_KEY = 'forge.run.selected';

/**
 * Project scripts as the title bar's run configurations: [dev ▾] ▶ ■ runs / stops the script in its
 * own named terminal (ForgeTerminalService.runScript). The selection is kept per project.
 */
@injectable()
export class ScriptRunConfigurations implements RunConfigurationProvider, Disposable {

    @inject(ForgeTerminalService) protected readonly service!: ForgeTerminalService;
    @inject(StorageService) protected readonly storage!: StorageService;
    @inject(WorkspaceService) protected readonly workspaceService!: WorkspaceService;

    protected readonly changeEmitter = new Emitter<void>();
    readonly onDidChange: Event<void> = this.changeEmitter.event;
    protected readonly toDispose = new DisposableCollection(this.changeEmitter);
    protected selected: string | undefined;
    protected key = '';

    @postConstruct()
    protected init(): void {
        this.toDispose.push(this.service.onDidChange(() => this.changeEmitter.fire()));
        this.loadSelection().catch(error => console.warn('Forge: could not read the selected run configuration', error));
    }

    dispose(): void {
        this.toDispose.dispose();
    }

    get configurations(): readonly RunConfiguration[] {
        const pinned = new Set(this.service.pinnedScriptIds);
        return this.service.scripts.map(script => {
            const tab = this.service.tabs.find(candidate => this.scriptOfTab(candidate.id) === script.id);
            const activity = tab ? this.service.tabActivity(tab.id) : undefined;
            return {
                id: script.id,
                label: script.name,
                detail: script.command,
                source: scriptFile(script),
                pinned: pinned.has(script.id),
                running: activity === 'running',
                failed: activity === 'error'
            };
        });
    }

    get selectedId(): string | undefined {
        const ids = this.service.scripts.map(script => script.id);
        return this.selected !== undefined && ids.includes(this.selected) ? this.selected : defaultScriptId(this.service.scripts);
    }

    select(id: string): void {
        this.selected = id;
        this.changeEmitter.fire();
        this.storage.setData(this.key, id).catch(error => console.warn('Forge: could not store the run configuration', error));
    }

    async run(id: string, options?: { readonly restart?: boolean }): Promise<void> {
        this.select(id);
        await this.service.runScript(id, { restart: options?.restart });
    }

    stop(id: string): Promise<void> {
        return this.service.stopScript(id);
    }

    togglePinned(id: string): void {
        const ids = this.service.scripts.map(script => script.id);
        const next = togglePin(ids, this.service.pinnedScriptIds, id);
        this.service.setScriptOrder(next.order, next.pinned);
    }

    protected scriptOfTab(tabId: string): string | undefined {
        const tab = this.service.getTab(tabId);
        return tab ? this.service.getSession(tab.activeSessionId)?.scriptId : undefined;
    }

    protected async loadSelection(): Promise<void> {
        const roots = await this.workspaceService.roots;
        const root = roots[0]?.resource.path.fsPath();
        this.key = root ? `${SELECTED_KEY}:${root}` : SELECTED_KEY;
        const stored = await this.storage.getData<string>(this.key);
        if (typeof stored === 'string' && this.selected === undefined) {
            this.selected = stored;
            this.changeEmitter.fire();
        }
    }
}
