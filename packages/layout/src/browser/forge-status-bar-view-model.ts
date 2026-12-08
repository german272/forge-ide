import { injectable } from '@theia/core/shared/inversify';
import { StatusBarViewModel } from '@theia/core/lib/browser/status-bar/status-bar-view-model';
import { StatusBarAlignment, StatusBarEntry } from '@theia/core/lib/browser/status-bar/status-bar-types';
import { arrangeStatusBarEntry } from '../common/status-bar-order.js';

/**
 * Re-orders the entries Theia and plugins put in the status bar into the WebStorm order instead
 * of reimplementing them (see common/status-bar-order.ts). Rebinding the view model catches every
 * writer: Theia binds `StatusBar` and `StatusBarImpl` as two instances sharing this model.
 */
@injectable()
export class ForgeStatusBarViewModel extends StatusBarViewModel {

    override set(id: string, entry: StatusBarEntry): void {
        if (entry.affinity) {
            // Positioned next to another entry: keep the plugin's intent.
            super.set(id, entry);
            return;
        }
        const placement = arrangeStatusBarEntry(id, entry.alignment === StatusBarAlignment.LEFT ? 'left' : 'right', entry.priority);
        if (!placement) {
            this.remove(id);
            return;
        }
        super.set(id, {
            ...entry,
            alignment: placement.side === 'left' ? StatusBarAlignment.LEFT : StatusBarAlignment.RIGHT,
            priority: placement.priority
        });
    }
}
