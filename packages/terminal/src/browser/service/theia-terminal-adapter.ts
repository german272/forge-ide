import { inject, injectable } from '@theia/core/shared/inversify';
import { CommandRegistry, CommandService } from '@theia/core/lib/common/command';
import { UriAwareCommandHandler } from '@theia/core/lib/common/uri-command-handler';
import type URI from '@theia/core/lib/common/uri';
import type { WidgetOpenerOptions } from '@theia/core/lib/browser/widget-open-handler';
import { TerminalCommands, TerminalFrontendContribution } from '@theia/terminal/lib/browser/terminal-frontend-contribution';
import type { TerminalCreationHandler } from '@theia/terminal/lib/browser/terminal-creation-handler';
import type { TerminalWidget } from '@theia/terminal/lib/browser/base/terminal-widget';
import { ForgeTerminalCommands } from '@forge/core';
import { ForgeTerminalServiceImpl } from './forge-terminal-service.js';

/**
 * Theia's terminal contribution, rebound so every terminal lives in the Forge strip and panel:
 * no terminal is docked into the bottom panel on a fresh layout, `terminal:new` / `terminal:context`
 * (the tree's "Open in Terminal") / toggle / split / kill go through the Forge service.
 * Everything else (profiles, colours, keybindings, the TerminalService API used by plugins and tasks)
 * stays Theia's.
 */
@injectable()
export class ForgeTheiaTerminalContribution extends TerminalFrontendContribution {

    @inject(ForgeTerminalServiceImpl) protected readonly forgeTerminals!: ForgeTerminalServiceImpl;
    @inject(CommandService) protected readonly forgeCommandService!: CommandService;

    /** Theia adds a terminal to the bottom panel of a fresh layout; Forge prepares its own in the background. */
    override async initializeLayout(): Promise<void> {
        // Intentionally empty.
    }

    override registerCommands(commands: CommandRegistry): void {
        super.registerCommands(commands);
        this.replace(commands, TerminalCommands.NEW.id, {
            execute: () => this.forgeCommandService.executeCommand(ForgeTerminalCommands.NEW)
        });
        this.replace(commands, TerminalCommands.NEW_ACTIVE_WORKSPACE.id, {
            execute: () => this.forgeCommandService.executeCommand(ForgeTerminalCommands.NEW)
        });
        this.replace(commands, TerminalCommands.TERMINAL_CONTEXT.id, UriAwareCommandHandler.MonoSelect(this.selectionService, {
            execute: (uri: URI) => this.forgeCommandService.executeCommand(ForgeTerminalCommands.OPEN_IN_FOLDER, uri)
        }));
        this.replace(commands, TerminalCommands.TOGGLE_TERMINAL.id, {
            execute: () => this.forgeTerminals.togglePanel()
        });
        this.replace(commands, TerminalCommands.SPLIT.id, {
            execute: () => this.forgeCommandService.executeCommand(ForgeTerminalCommands.SPLIT_RIGHT)
        });
        this.replace(commands, TerminalCommands.KILL_TERMINAL.id, {
            execute: () => this.forgeCommandService.executeCommand(ForgeTerminalCommands.CLOSE)
        });
    }

    protected replace(commands: CommandRegistry, id: string, handler: Parameters<CommandRegistry['registerHandler']>[1]): void {
        const command = commands.getCommand(id) ?? { id };
        commands.unregisterCommand(id);
        commands.registerCommand(command, handler);
    }

    protected override toggleTerminal(): void {
        this.forgeTerminals.togglePanel().catch(error => console.error('Forge: could not toggle the terminal panel', error));
    }

    override async openInTerminal(uri: URI): Promise<void> {
        await this.forgeCommandService.executeCommand(ForgeTerminalCommands.OPEN_IN_FOLDER, uri);
    }
}

/**
 * Claims terminals opened through Theia's TerminalService.open (plugins, tasks, Theia profiles) before
 * Theia's default handler (priority -100) docks them into the bottom panel.
 */
@injectable()
export class ForgeTerminalCreationHandler implements TerminalCreationHandler {

    readonly priority = 100;

    @inject(ForgeTerminalServiceImpl) protected readonly forgeTerminals!: ForgeTerminalServiceImpl;

    onWillOpenTerminal(terminal: TerminalWidget, options?: WidgetOpenerOptions): boolean {
        const focus = options?.mode !== 'reveal' && options?.mode !== 'open';
        this.forgeTerminals.adoptWidget(terminal, { focus }).catch(error => console.error('Forge: could not adopt a terminal', error));
        return true;
    }
}
