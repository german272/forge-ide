import { inject, injectable } from '@theia/core/shared/inversify';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { CommonMenus } from '@theia/core/lib/browser/common-menus';
import { TabBarToolbarContribution, TabBarToolbarRegistry } from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { WidgetFactory, WidgetManager } from '@theia/core/lib/browser/widget-manager';
import { Widget } from '@theia/core/lib/browser/widgets/widget';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { MenuContribution, MenuModelRegistry } from '@theia/core/lib/common/menu';
import { ForgePluginCommands } from '@forge/core';
import { PLUGINS_WINDOW_WIDGET_ID, PluginsWindowCommands, SETTINGS_WIDGET_ID } from '../../common/window/plugins-window-commands.js';
import { InstallVsixResult, parseInstallVsixArg, parseOpenArgs, PluginsWindowOpenArgs } from '../../common/window/plugins-window-protocol.js';
import { PluginsWindowView } from './plugins-window-api.js';
import { PluginsWindowUiLoader } from './plugins-window-ui-loader.js';

const CATEGORY = 'Forge';

export const OpenPluginsCommand: Command = { id: ForgePluginCommands.OPEN, category: CATEGORY, label: 'Plugins…' };
export const InstallVsixCommand: Command = { id: ForgePluginCommands.INSTALL_VSIX, category: CATEGORY, label: 'Install Plugin from VSIX…' };
export const ShowRecommendationsCommand: Command = { id: ForgePluginCommands.SHOW_RECOMMENDATIONS, category: CATEGORY, label: 'Show Recommended Plugins' };
export const DisablePluginCommand: Command = { id: PluginsWindowCommands.DISABLE, category: CATEGORY, label: 'Disable Plugin…' };
export const EnablePluginCommand: Command = { id: PluginsWindowCommands.ENABLE, category: CATEGORY, label: 'Enable Plugin…' };
export const UninstallPluginCommand: Command = { id: PluginsWindowCommands.UNINSTALL, category: CATEGORY, label: 'Uninstall Plugin…' };

/** A plugin id argument, or undefined (the operation asks with a quick pick). */
function pluginIdArg(arg: unknown): string | undefined {
    return typeof arg === 'string' && arg.trim() !== '' ? arg.trim() : undefined;
}

/**
 * Eager part of the Plugins window: commands (palette, Find Action), the app menu item next to Settings, the
 * «Plugins» button on the Settings tab toolbar and the widget factory. Everything else is the lazy chunk.
 */
@injectable()
export class PluginsWindowContribution implements CommandContribution, MenuContribution, TabBarToolbarContribution, WidgetFactory {

    readonly id = PLUGINS_WINDOW_WIDGET_ID;

    @inject(PluginsWindowUiLoader) protected readonly loader!: PluginsWindowUiLoader;
    @inject(WidgetManager) protected readonly widgetManager!: WidgetManager;
    @inject(ApplicationShell) protected readonly shell!: ApplicationShell;

    async createWidget(): Promise<Widget> {
        const ui = await this.loader.load();
        return ui.createWidget();
    }

    async open(args: PluginsWindowOpenArgs = {}): Promise<PluginsWindowView> {
        const widget = await this.widgetManager.getOrCreateWidget<PluginsWindowView>(PLUGINS_WINDOW_WIDGET_ID);
        if (!widget.isAttached) {
            await this.shell.addWidget(widget, { area: 'main' });
        }
        await this.shell.activateWidget(widget.id);
        widget.applyArgs(args);
        return widget;
    }

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(OpenPluginsCommand, {
            execute: async (arg?: unknown) => {
                await this.open(parseOpenArgs(arg));
            }
        });
        registry.registerCommand(InstallVsixCommand, {
            execute: async (arg?: unknown): Promise<InstallVsixResult | undefined> => {
                const ui = await this.loader.load();
                return ui.installVsix(parseInstallVsixArg(arg));
            }
        });
        registry.registerCommand(ShowRecommendationsCommand, {
            execute: async () => {
                await this.open({ tab: 'installed', query: '@recommended' });
            }
        });
        registry.registerCommand(DisablePluginCommand, {
            execute: async (arg?: unknown) => (await this.loader.load()).setEnabledGlobally(pluginIdArg(arg), false)
        });
        registry.registerCommand(EnablePluginCommand, {
            execute: async (arg?: unknown) => (await this.loader.load()).setEnabledGlobally(pluginIdArg(arg), true)
        });
        registry.registerCommand(UninstallPluginCommand, {
            execute: async (arg?: unknown) => (await this.loader.load()).uninstall(pluginIdArg(arg))
        });
    }

    registerMenus(menus: MenuModelRegistry): void {
        // Next to Settings: the app menu's Settings group (File › Preferences on macOS) and the gear menu.
        menus.registerMenuAction(CommonMenus.FILE_SETTINGS_SUBMENU_OPEN, {
            commandId: OpenPluginsCommand.id,
            label: 'Plugins…',
            order: 'a50'
        });
        menus.registerMenuAction(CommonMenus.MANAGE_SETTINGS, {
            commandId: OpenPluginsCommand.id,
            label: 'Plugins',
            order: 'a50'
        });
    }

    registerToolbarItems(toolbar: TabBarToolbarRegistry): void {
        toolbar.registerItem({
            id: 'forge.plugins.open.settingsToolbar',
            command: OpenPluginsCommand.id,
            text: 'Plugins',
            tooltip: 'Open the Plugins window',
            priority: 1,
            isVisible: (widget?: Widget) => widget?.id === SETTINGS_WIDGET_ID
        });
    }
}
