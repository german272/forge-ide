import '../../../src/browser/style/panel.css';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { WidgetFactory } from '@theia/core/lib/browser/widget-manager';
import { CommandContribution } from '@theia/core/lib/common/command';
import { MenuContribution } from '@theia/core/lib/common/menu';
import { ToolWindowContribution } from '@forge/layout/lib/browser/tool-window-registry';
import type { TerminalBindings } from '../terminal-frontend-module.js';
import { ForgeTerminalPanelController, ForgeTerminalService, TerminalDom } from '../terminal-service-api.js';
import { TerminalEditorHosts } from './editor-host.js';
import { TerminalPanelContribution } from './panel-contribution.js';
import { TerminalPanelControllerImpl } from './panel-controller.js';
import { LazyTerminalService, TerminalPanelWidgetFactory } from './panel-symbols.js';
import { TerminalPanelWidget } from './terminal-panel-widget.js';

/** Bindings of the 'panel' piece: the Terminal tool window, its controller and commands. */
export const bindTerminalPanel: TerminalBindings = (bind, _unbind, _isBound, _rebind) => {
    bind(LazyTerminalService).toFactory(context => () => context.container.get<ForgeTerminalService>(ForgeTerminalService));
    bind(TerminalEditorHosts).toSelf().inSingletonScope();

    bind(TerminalPanelWidget).toSelf().inSingletonScope().onActivation((context, panel) => {
        context.container.get(TerminalPanelControllerImpl).connect(panel);
        return panel;
    });
    bind(TerminalPanelWidgetFactory).toFactory(context => () => context.container.get(TerminalPanelWidget));
    bind(WidgetFactory).toDynamicValue(context => ({
        id: TerminalDom.PANEL_ID,
        createWidget: () => context.container.get(TerminalPanelWidget)
    })).inSingletonScope();

    bind(TerminalPanelControllerImpl).toSelf().inSingletonScope();
    bind(ForgeTerminalPanelController).toService(TerminalPanelControllerImpl);
    bind(FrontendApplicationContribution).toService(TerminalPanelControllerImpl);

    bind(TerminalPanelContribution).toSelf().inSingletonScope();
    bind(ToolWindowContribution).toService(TerminalPanelContribution);
    bind(CommandContribution).toService(TerminalPanelContribution);
    bind(MenuContribution).toService(TerminalPanelContribution);
};
