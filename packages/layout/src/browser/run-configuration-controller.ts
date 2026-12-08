import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { Event } from '@theia/core/lib/common/event';
import { ForgeRunCommands } from '@forge/core';
import { RunConfigurationProvider, RunGroupView, runGroupView } from './run-configurations.js';
import type { RunConfigurationMenu, RunMenuHost } from './run-configuration-menu.js';

/** The title bar's [configuration ▾] button the dropdown opens under. */
export const RUN_CONFIG_BUTTON_SELECTOR = '.forge-run-group .forge-run-config';

/** A press on the open dropdown's anchor closes it; the click that follows must not reopen it. */
const REOPEN_GUARD_MS = 400;

/**
 * The title bar's run group: [configuration ▾] ▶ 🐞 ■. Delegates to the optional
 * RunConfigurationProvider and registers Run / Stop / Select Configuration.
 */
@injectable()
export class RunConfigurationController implements CommandContribution {

    @inject(RunConfigurationProvider) @optional() protected readonly provider: RunConfigurationProvider | undefined;

    protected menu: RunConfigurationMenu | undefined;
    protected closedByAnchorAt = Number.NEGATIVE_INFINITY;

    get onDidChange(): Event<void> {
        return this.provider?.onDidChange ?? Event.None;
    }

    get view(): RunGroupView {
        return runGroupView(this.provider);
    }

    registerCommands(registry: CommandRegistry): void {
        const enabled = () => this.view.enabled;
        registry.registerCommand(Command.toDefaultLocalizedCommand({ id: ForgeRunCommands.RUN, category: 'Run', label: 'Run' }), {
            execute: (options?: unknown) => this.run(isRestart(options)),
            isEnabled: enabled
        });
        registry.registerCommand(Command.toDefaultLocalizedCommand({ id: ForgeRunCommands.STOP, category: 'Run', label: 'Stop' }), {
            execute: () => this.stop(),
            isEnabled: () => this.view.canStop
        });
        registry.registerCommand(Command.toDefaultLocalizedCommand({ id: ForgeRunCommands.SELECT_CONFIGURATION, category: 'Run', label: 'Select Run Configuration…' }), {
            execute: () => this.toggleMenu(),
            isEnabled: enabled
        });
    }

    async run(restart = false): Promise<void> {
        const selected = this.view.selected;
        if (this.provider && selected) {
            await this.provider.run(selected.id, { restart });
        }
    }

    async stop(): Promise<void> {
        const selected = this.view.selected;
        if (this.provider && selected?.running) {
            await this.provider.stop(selected.id);
        }
    }

    get isMenuOpen(): boolean {
        return this.menu !== undefined && !this.menu.isDisposed;
    }

    /** Opens the dropdown under the [configuration ▾] button, or closes it when open. */
    async toggleMenu(anchor?: HTMLElement): Promise<void> {
        if (this.isMenuOpen) {
            this.menu?.dispose();
            return;
        }
        if (performance.now() - this.closedByAnchorAt < REOPEN_GUARD_MS) {
            return;
        }
        const provider = this.provider;
        const target = anchor ?? document.querySelector<HTMLElement>(RUN_CONFIG_BUTTON_SELECTOR) ?? undefined;
        if (!provider || !target) {
            return;
        }
        // Not needed at startup: loaded on the first open only.
        const { RunConfigurationMenu } = await import('./run-configuration-menu.js');
        if (this.isMenuOpen) {
            return;
        }
        const menu = new RunConfigurationMenu(target, this.menuHost(provider), () => {
            if (menu.anchorPressed) {
                this.closedByAnchorAt = performance.now();
            }
            if (this.menu === menu) {
                this.menu = undefined;
            }
        });
        this.menu = menu;
    }

    protected menuHost(provider: RunConfigurationProvider): RunMenuHost {
        const report = (action: string) => (error: unknown) => console.error(`Forge: could not ${action}`, error);
        return {
            get configurations() {
                return provider.configurations;
            },
            get selectedId() {
                return runGroupView(provider).selected?.id;
            },
            onDidChange: provider.onDidChange,
            select: id => provider.select(id),
            run: (id, restart) => provider.run(id, { restart }).catch(report('run the configuration')),
            stop: id => provider.stop(id).catch(report('stop the configuration')),
            togglePinned: id => provider.togglePinned(id)
        };
    }
}

function isRestart(options: unknown): boolean {
    return typeof options === 'object' && options !== null && (options as { readonly restart?: unknown }).restart === true;
}
