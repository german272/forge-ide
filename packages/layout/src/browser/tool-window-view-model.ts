import { injectable } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { StripeZone } from '../common/tool-window-model.js';

export interface StripeItem {
    readonly id: string;
    readonly label: string;
    readonly iconClass: string;
    /** Name and hotkey, e.g. `Project (Alt+1)`. */
    readonly tooltip: string;
    /** The tool window is open (visible). */
    readonly active: boolean;
}

export type StripeSnapshot = Readonly<Record<StripeZone, readonly StripeItem[]>>;

/** What a click, a drop or a context menu on a stripe button does; implemented by ToolWindowManager. */
export interface StripeActions {
    toggle(id: string): void;
    move(id: string, zone: StripeZone, index: number): void;
    showContextMenu(id: string, anchor: { x: number; y: number }, target: HTMLElement): void;
}

const NO_ACTIONS: StripeActions = {
    toggle: () => undefined,
    move: () => undefined,
    showContextMenu: () => undefined
};

/**
 * Data the stripe widgets render, filled by ToolWindowManager. A plain holder without Theia
 * dependencies, so the stripes do not depend on the shell they are part of.
 */
@injectable()
export class ToolWindowViewModel {

    protected _snapshot: StripeSnapshot = { leftTop: [], leftBottom: [], rightTop: [], rightBottom: [] };
    protected _dragging: string | undefined;
    protected _actions: StripeActions = NO_ACTIONS;

    protected readonly onDidChangeEmitter = new Emitter<void>();
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    get snapshot(): StripeSnapshot {
        return this._snapshot;
    }

    get actions(): StripeActions {
        return this._actions;
    }

    /** Id of the tool window whose button is being dragged; both stripes show drop zones meanwhile. */
    get dragging(): string | undefined {
        return this._dragging;
    }

    setActions(actions: StripeActions): void {
        this._actions = actions;
    }

    update(snapshot: StripeSnapshot): void {
        this._snapshot = snapshot;
        this.onDidChangeEmitter.fire();
    }

    setDragging(id: string | undefined): void {
        if (this._dragging !== id) {
            this._dragging = id;
            this.onDidChangeEmitter.fire();
        }
    }
}
