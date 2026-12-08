import { inject, injectable } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { ThemeService } from '@theia/core/lib/browser/theming';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { PreferenceService } from '@theia/core/lib/common/preferences/preference-service';
import { MonacoThemingService } from '@theia/monaco/lib/browser/monaco-theming-service';
import { getThemes } from '@theia/monaco/lib/browser/monaco-indexed-db';
import { ForgeCommands } from '@forge/core';
import { FORGE_PALETTES, ForgePalette } from '../common/palettes.js';
import { buildVsCodeTheme } from '../common/theme-json.js';
import { nextForgeThemeId } from '../common/forge-themes.js';
import { REDUCE_MOTION_PREFERENCE } from './forge-theme-preferences.js';

export const ToggleThemeCommand: Command = {
    id: ForgeCommands.TOGGLE_THEME,
    category: 'Forge',
    label: 'Toggle Dark/Light Theme'
};

/** Body class that turns animations off, set from the `forge.reduceMotion` preference. */
export const REDUCED_MOTION_CLASS = 'forge-reduced-motion';

@injectable()
export class ForgeThemeContribution implements FrontendApplicationContribution, CommandContribution {

    @inject(MonacoThemingService) protected readonly monacoThemingService!: MonacoThemingService;
    @inject(ThemeService) protected readonly themeService!: ThemeService;
    @inject(PreferenceService) protected readonly preferences!: PreferenceService;

    initialize(): void {
        void this.registerThemes();
        this.preferences.ready.then(() => {
            this.applyReducedMotion();
            this.preferences.onPreferenceChanged(change => {
                if (change.preferenceName === REDUCE_MOTION_PREFERENCE) {
                    this.applyReducedMotion();
                }
            });
        });
    }

    /**
     * Registers Forge Dark/Light the way VS Code themes from plugins are registered: workbench colours,
     * Monaco colours and TextMate token colours from one VS Code theme JSON. Monaco persists parsed themes
     * in IndexedDB and restores them asynchronously on startup, so wait for that read first: otherwise a stale
     * copy from a previous version could be re-registered over the fresh one.
     */
    protected async registerThemes(): Promise<void> {
        try {
            await getThemes();
        } catch {
            // No IndexedDB: nothing to wait for.
        }
        for (const palette of FORGE_PALETTES) {
            this.registerTheme(palette);
        }
    }

    protected registerTheme(palette: ForgePalette): void {
        this.monacoThemingService.registerParsedTheme({
            id: palette.id,
            label: palette.label,
            uiTheme: palette.type === 'light' ? 'vs' : 'vs-dark',
            json: buildVsCodeTheme(palette)
        });
    }

    protected applyReducedMotion(): void {
        const reduce = this.preferences.get<boolean>(REDUCE_MOTION_PREFERENCE, false);
        document.body.classList.toggle(REDUCED_MOTION_CLASS, reduce);
    }

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(ToggleThemeCommand, {
            execute: () => {
                const current = this.themeService.getCurrentTheme();
                this.themeService.setCurrentTheme(nextForgeThemeId(current.id, current.type), true);
            }
        });
    }
}
