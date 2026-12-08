import { inject, injectable } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { ThemeService } from '@theia/core/lib/browser/theming';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { PreferenceScope } from '@theia/core/lib/common/preferences/preference-scope';
import { PreferenceService } from '@theia/core/lib/common/preferences/preference-service';
import { ForgeFirstRunCommands } from '@forge/core';
import { KEYMAP_PREFERENCE } from '@forge/keymap/lib/common/keymap-preferences';
import { FirstRunServer } from '../common/first-run-protocol.js';
import { COLOR_THEME_PREFERENCE, initialSelection } from '../common/first-run-options.js';
import type { FirstRunSelection } from './ui/first-run-dialog.js';

export const ShowFirstRunCommand: Command = {
    id: ForgeFirstRunCommands.SHOW,
    category: 'Forge',
    label: 'Choose Keymap and Theme…'
};

export const FirstRunServerProvider = Symbol('FirstRunServerProvider');
export type FirstRunServerProvider = () => FirstRunServer;

/**
 * First launch (stage 7). After the layout is restored (startup marks are already taken) the view asks the
 * backend for the claim; the one view that gets it shows «Welcome to Forge IDE». The dialog code is a lazy
 * chunk: the eager part is the command and one RPC call.
 */
@injectable()
export class FirstRunContribution implements FrontendApplicationContribution, CommandContribution {

    @inject(FirstRunServerProvider) protected readonly server!: FirstRunServerProvider;
    @inject(PreferenceService) protected readonly preferences!: PreferenceService;
    @inject(ThemeService) protected readonly themeService!: ThemeService;

    protected showing = false;

    onDidInitializeLayout(): void {
        // A macrotask later: never in the way of the layout-ready mark or the first paint.
        setTimeout(() => this.showIfFirstRun().catch(error => console.error('Forge first run: could not show the dialog', error)), 0);
    }

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(ShowFirstRunCommand, {
            execute: () => this.show(false)
        });
    }

    protected async showIfFirstRun(): Promise<void> {
        if (await this.server().claim()) {
            await this.show(true);
        }
    }

    /**
     * Shows the dialog. Start writes `forge.keymap` and `workbench.colorTheme` (user scope) and the marker.
     * Escape / close reverts the preview; on the first run it still writes the marker with the initial
     * (default) selection, so the dialog does not come back.
     */
    async show(firstRun: boolean): Promise<FirstRunSelection | undefined> {
        if (this.showing) {
            return undefined;
        }
        this.showing = true;
        try {
            const [{ FirstRunDialog }] = await Promise.all([import('./ui/first-run-dialog.js'), this.preferences.ready]);
            const originalThemeId = this.themeService.getCurrentTheme().id;
            const initial = initialSelection(this.preferences.get(KEYMAP_PREFERENCE), originalThemeId);
            const dialog = new FirstRunDialog({
                initial,
                previewTheme: theme => this.themeService.setCurrentTheme(theme, false)
            });
            const selection = await dialog.open();
            if (selection) {
                await this.apply(selection);
                await this.server().complete({ ...selection, completedAt: Date.now() });
            } else {
                this.themeService.setCurrentTheme(originalThemeId, false);
                if (firstRun) {
                    await this.server().complete({ ...initial, completedAt: Date.now() });
                }
            }
            return selection;
        } finally {
            this.showing = false;
        }
    }

    protected async apply(selection: FirstRunSelection): Promise<void> {
        this.themeService.setCurrentTheme(selection.theme, false);
        await this.preferences.set(KEYMAP_PREFERENCE, selection.keymap, PreferenceScope.User);
        await this.preferences.set(COLOR_THEME_PREFERENCE, selection.theme, PreferenceScope.User);
    }
}
