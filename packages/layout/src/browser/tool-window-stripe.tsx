import * as React from '@theia/core/shared/react';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { StripeZone } from '../common/tool-window-model.js';
import { domSafeId } from '../common/tool-window-utils.js';
import { StripeItem, ToolWindowViewModel } from './tool-window-view-model.js';

export type StripeSide = 'left' | 'right';

export const ToolWindowStripeFactory = Symbol('ToolWindowStripeFactory');
export type ToolWindowStripeFactory = (side: StripeSide) => ToolWindowStripe;

const DRAG_MIME = 'application/x-forge-tool-window';

/**
 * A 40px vertical stripe of icon-only tool window buttons at the window edge: the top group docks
 * to the side panel, the bottom group to the bottom panel. Buttons are dragged between groups and
 * stripes (HTML5 drag and drop) to move a window to another side.
 */
@injectable()
export class ToolWindowStripe extends ReactWidget {

    @inject(ToolWindowViewModel) protected readonly model!: ToolWindowViewModel;

    protected side: StripeSide = 'left';
    protected dropZone: StripeZone | undefined;

    configure(side: StripeSide): this {
        this.side = side;
        this.id = `forge-stripe-${side}`;
        this.addClass('forge-stripe');
        this.addClass(`forge-stripe-${side}`);
        this.node.setAttribute('role', 'toolbar');
        this.node.setAttribute('aria-orientation', 'vertical');
        this.node.setAttribute('aria-label', side === 'left' ? 'Tool windows, left' : 'Tool windows, right');
        this.update();
        return this;
    }

    @postConstruct()
    protected init(): void {
        this.toDispose.push(this.model.onDidChange(() => this.update()));
    }

    protected get zones(): [StripeZone, StripeZone] {
        return this.side === 'left' ? ['leftTop', 'leftBottom'] : ['rightTop', 'rightBottom'];
    }

    protected render(): React.ReactNode {
        const [top, bottom] = this.zones;
        const dragging = this.model.dragging !== undefined;
        return <div className={'forge-stripe-content' + (dragging ? ' forge-stripe-dragging' : '')}>
            {this.renderGroup(top, 'forge-stripe-group-top')}
            {this.renderGroup(bottom, 'forge-stripe-group-bottom')}
        </div>;
    }

    protected renderGroup(zone: StripeZone, className: string): React.ReactNode {
        const items = this.model.snapshot[zone];
        const isDropTarget = this.dropZone === zone && this.model.dragging !== undefined;
        return <div
            className={`forge-stripe-group ${className}` + (isDropTarget ? ' forge-stripe-drop-target' : '')}
            data-zone={zone}
            onDragOver={event => this.onDragOver(event, zone)}
            onDragLeave={event => this.onDragLeave(event, zone)}
            onDrop={event => this.onDrop(event, zone)}>
            {items.map(item => this.renderButton(item))}
        </div>;
    }

    protected renderButton(item: StripeItem): React.ReactNode {
        return <button
            key={item.id}
            id={`forge-stripe-button-${domSafeId(item.id)}`}
            type='button'
            className={'forge-stripe-button' + (item.active ? ' forge-active' : '') + (this.model.dragging === item.id ? ' forge-dragged' : '')}
            data-tool-window={item.id}
            title={item.tooltip}
            aria-label={item.label}
            aria-pressed={item.active}
            draggable={true}
            onClick={() => this.model.actions.toggle(item.id)}
            onContextMenu={event => {
                event.preventDefault();
                this.model.actions.showContextMenu(item.id, { x: event.clientX, y: event.clientY }, event.currentTarget);
            }}
            onDragStart={event => {
                event.dataTransfer.setData(DRAG_MIME, item.id);
                event.dataTransfer.effectAllowed = 'move';
                this.model.setDragging(item.id);
            }}
            onDragEnd={() => this.endDrag()}>
            <span className={`forge-stripe-icon ${item.iconClass}`} aria-hidden='true' />
        </button>;
    }

    protected onDragOver(event: React.DragEvent<HTMLDivElement>, zone: StripeZone): void {
        if (!event.dataTransfer.types.includes(DRAG_MIME)) {
            return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        if (this.dropZone !== zone) {
            this.dropZone = zone;
            this.update();
        }
    }

    protected onDragLeave(event: React.DragEvent<HTMLDivElement>, zone: StripeZone): void {
        const related = event.relatedTarget;
        if (this.dropZone === zone && !(related instanceof Node && event.currentTarget.contains(related))) {
            this.dropZone = undefined;
            this.update();
        }
    }

    protected onDrop(event: React.DragEvent<HTMLDivElement>, zone: StripeZone): void {
        const id = event.dataTransfer.getData(DRAG_MIME);
        if (!id) {
            return;
        }
        event.preventDefault();
        const index = this.dropIndex(event.currentTarget, id, event.clientY);
        this.endDrag();
        this.model.actions.move(id, zone, index);
    }

    /** Position among the group's buttons, not counting the dragged one, from the pointer's y. */
    protected dropIndex(group: HTMLElement, draggedId: string, clientY: number): number {
        const buttons = Array.from(group.querySelectorAll<HTMLElement>('.forge-stripe-button'))
            .filter(button => button.dataset.toolWindow !== draggedId);
        const index = buttons.findIndex(button => {
            const rect = button.getBoundingClientRect();
            return clientY < rect.top + rect.height / 2;
        });
        return index < 0 ? buttons.length : index;
    }

    protected endDrag(): void {
        this.dropZone = undefined;
        this.model.setDragging(undefined);
        this.update();
    }
}
