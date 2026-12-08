import { injectable } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';

/**
 * Signals from the shell classes this package rebinds (side panels refreshed, bottom panel
 * expanded or collapsed, area maximised). Theia has no events for these, and the stripes need
 * them to highlight the open tool window. Dependency-free so the shell can inject it.
 */
@injectable()
export class LayoutEvents {
    protected readonly onDidChangePanelsEmitter = new Emitter<void>();
    readonly onDidChangePanels: Event<void> = this.onDidChangePanelsEmitter.event;

    firePanelsChanged(): void {
        this.onDidChangePanelsEmitter.fire();
    }
}
