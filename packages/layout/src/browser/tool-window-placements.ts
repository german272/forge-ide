import { inject, injectable } from '@theia/core/shared/inversify';
import { StorageService } from '@theia/core/lib/browser/storage-service';
import { Emitter, Event } from '@theia/core/lib/common/event';
import {
    arrangeStripes, createEmptyLayoutState, defaultZoneForArea, moveToolWindow, parseLayoutState, storedZoneOf,
    StripeZone, ToolWindowLayoutState, ToolWindowPlacement, ZoneLists
} from '../common/tool-window-model.js';
import { ToolWindowRegistry } from './tool-window-registry.js';

/**
 * Which zone every tool window is in, persisted through Theia's StorageService. In this app the
 * workspace package rebinds it to WorkspaceStorageService, so the placement is stored per
 * workspace (stage 4 moves it to per-project storage). Sizes and visibility are persisted by
 * Theia's own ShellLayoutRestorer in the same storage.
 *
 * Has no dependency on ApplicationShell: the shell asks it (through the WidgetAreaResolver) where
 * to dock widgets while it is being constructed.
 */
@injectable()
export class ToolWindowPlacements {

    static readonly STORAGE_KEY = 'forge.layout.toolWindows';

    @inject(StorageService) protected readonly storage!: StorageService;
    @inject(ToolWindowRegistry) protected readonly registry!: ToolWindowRegistry;

    protected state: ToolWindowLayoutState = createEmptyLayoutState();
    protected loading: Promise<void> | undefined;

    protected readonly onDidChangeEmitter = new Emitter<void>();
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    /** Reads the stored placement once; until then defaults apply. */
    load(): Promise<void> {
        if (!this.loading) {
            this.loading = this.storage.getData<unknown>(ToolWindowPlacements.STORAGE_KEY)
                .then(raw => {
                    this.state = parseLayoutState(raw);
                    this.onDidChangeEmitter.fire();
                }, error => console.warn('Forge: could not read the tool window layout', error));
        }
        return this.loading;
    }

    /** Tool window id for a shell widget: a registered one, or the widget id itself (dynamic tool window). */
    toolWindowIdOf(widgetId: string): string {
        return this.registry.findOwner(widgetId)?.id ?? widgetId;
    }

    /** Zone of a registered or dynamic tool window. `fallbackArea` decides for dynamic ones never placed. */
    zoneOf(toolWindowId: string, fallbackArea?: string): StripeZone | undefined {
        const stored = storedZoneOf(this.state, toolWindowId);
        if (stored) {
            return stored;
        }
        const descriptor = this.registry.get(toolWindowId);
        return descriptor?.defaultZone ?? (fallbackArea ? defaultZoneForArea(fallbackArea) : undefined);
    }

    arrange(windows: readonly ToolWindowPlacement[]): ZoneLists {
        return arrangeStripes(this.state, windows);
    }

    move(shown: ZoneLists, toolWindowId: string, zone: StripeZone, index: number): void {
        this.state = moveToolWindow(this.state, shown, toolWindowId, zone, index);
        this.storage.setData(ToolWindowPlacements.STORAGE_KEY, this.state)
            .catch(error => console.warn('Forge: could not store the tool window layout', error));
        this.onDidChangeEmitter.fire();
    }
}
