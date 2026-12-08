import { injectable, inject, named } from '@theia/core/shared/inversify';
import { ContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { Widget } from '@theia/core/lib/browser/widgets/widget';
import { ToolWindowId } from '@forge/core';
import { StripeZone } from '../common/tool-window-model.js';

/**
 * A tool window with a stripe button. Built-in ones are registered by this package; later stages
 * (git log, run, find) register theirs through {@link ToolWindowContribution}. Views nobody
 * registered (plugin view containers, other Theia views) still get a button: the manager makes a
 * "dynamic" tool window out of every widget docked to a side area.
 */
export interface ToolWindowDescriptor {
    readonly id: ToolWindowId;
    readonly label: string;
    /** CSS classes of the 16px icon, e.g. `forge-icon forge-icon-project`. */
    readonly iconClass: string;
    readonly defaultZone: StripeZone;
    /** Default position in the zone, smaller first. */
    readonly order: number;
    /** Whether a shell widget belongs to this tool window (a tool window may own several, e.g. terminals). */
    ownsWidget(widgetId: string): boolean;
    /**
     * Creates or returns the widget to show when none is attached yet. The manager docks it into
     * the window's zone and activates it. May also open it itself (e.g. `terminal:new`).
     */
    open(): Promise<Widget | undefined>;
}

export const ToolWindowContribution = Symbol('ToolWindowContribution');
export interface ToolWindowContribution {
    registerToolWindows(registry: ToolWindowRegistry): void;
}

@injectable()
export class ToolWindowRegistry {

    @inject(ContributionProvider) @named(ToolWindowContribution)
    protected readonly contributions!: ContributionProvider<ToolWindowContribution>;

    protected readonly descriptors = new Map<ToolWindowId, ToolWindowDescriptor>();
    protected initialized = false;

    /**
     * `override: true` replaces an already registered tool window with the same id: a feature
     * package taking over a built-in one (e.g. `tree` replacing the stock Explorer behind Project).
     */
    register(descriptor: ToolWindowDescriptor, options?: { readonly override?: boolean }): void {
        if (this.descriptors.has(descriptor.id) && !options?.override) {
            console.warn(`Forge: tool window '${descriptor.id}' is already registered`);
            return;
        }
        this.descriptors.set(descriptor.id, descriptor);
    }

    getAll(): ToolWindowDescriptor[] {
        this.ensureInitialized();
        return Array.from(this.descriptors.values());
    }

    get(id: ToolWindowId): ToolWindowDescriptor | undefined {
        this.ensureInitialized();
        return this.descriptors.get(id);
    }

    /** The registered tool window a shell widget belongs to. */
    findOwner(widgetId: string): ToolWindowDescriptor | undefined {
        this.ensureInitialized();
        for (const descriptor of this.descriptors.values()) {
            if (descriptor.ownsWidget(widgetId)) {
                return descriptor;
            }
        }
        return undefined;
    }

    protected ensureInitialized(): void {
        if (!this.initialized) {
            this.initialized = true;
            for (const contribution of this.contributions.getContributions()) {
                contribution.registerToolWindows(this);
            }
        }
    }
}
