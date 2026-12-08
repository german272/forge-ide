import { inject, injectable } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { QuickInputService } from '@theia/core/lib/common/quick-pick-service';
import URI from '@theia/core/lib/common/uri';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { ForgeTerminalCommands } from '@forge/core';
import { ForgeTerminalServiceImpl } from './forge-terminal-service.js';

const CATEGORY = 'Terminal';

/** Labels of the commands this piece implements (keys come from @forge/keymap). */
export namespace ForgeTerminalServiceCommands {
    export const NEW: Command = { id: ForgeTerminalCommands.NEW, label: 'New Terminal', category: CATEGORY };
    export const NEXT: Command = { id: ForgeTerminalCommands.NEXT, label: 'Next Terminal', category: CATEGORY };
    export const PREVIOUS: Command = { id: ForgeTerminalCommands.PREVIOUS, label: 'Previous Terminal', category: CATEGORY };
    export const CLOSE: Command = { id: ForgeTerminalCommands.CLOSE, label: 'Close Terminal', category: CATEGORY };
    export const CLOSE_OTHERS: Command = { id: ForgeTerminalCommands.CLOSE_OTHERS, label: 'Close Other Terminals', category: CATEGORY };
    export const RENAME: Command = { id: ForgeTerminalCommands.RENAME, label: 'Rename Terminal…', category: CATEGORY };
    export const RESTART: Command = { id: ForgeTerminalCommands.RESTART, label: 'Restart Terminal', category: CATEGORY };
    export const RESTART_ALL: Command = { id: ForgeTerminalCommands.RESTART_ALL, label: 'Restart All Stopped Terminals', category: CATEGORY };
    export const RUN_SCRIPT: Command = { id: ForgeTerminalCommands.RUN_SCRIPT, label: 'Run Project Script…', category: CATEGORY };
    export const OPEN_IN_FOLDER: Command = { id: ForgeTerminalCommands.OPEN_IN_FOLDER, label: 'Open in Terminal', category: CATEGORY };
}

/**
 * Starts the terminal service after the layout is ready (idle, so cold start is not affected) and
 * registers the terminal commands that act on the model (tabs, scripts, restarts).
 */
@injectable()
export class TerminalServiceContribution implements FrontendApplicationContribution, CommandContribution {

    @inject(ForgeTerminalServiceImpl) protected readonly terminals!: ForgeTerminalServiceImpl;
    @inject(QuickInputService) protected readonly quickInput!: QuickInputService;
    @inject(FileService) protected readonly fileService!: FileService;

    onDidInitializeLayout(): void {
        this.terminals.scheduleStart();
    }

    onStop(): void {
        this.terminals.stop();
    }

    registerCommands(commands: CommandRegistry): void {
        const C = ForgeTerminalServiceCommands;
        commands.registerCommand(C.NEW, {
            execute: async (cwd?: unknown) => {
                const path = typeof cwd === 'string' || cwd instanceof URI ? await this.directoryOf(cwd) : undefined;
                return this.terminals.createTab({ cwd: path, activate: true, focus: true });
            }
        });
        commands.registerCommand(C.NEXT, { execute: () => this.terminals.nextTab() });
        commands.registerCommand(C.PREVIOUS, { execute: () => this.terminals.previousTab() });
        commands.registerCommand(C.CLOSE, {
            execute: async (tabId?: unknown) => {
                const id = await this.tabIdArg(tabId);
                if (id) {
                    await this.terminals.closeTab(id);
                }
            }
        });
        commands.registerCommand(C.CLOSE_OTHERS, {
            execute: async (tabId?: unknown) => {
                const id = await this.tabIdArg(tabId);
                if (id) {
                    await this.terminals.closeOtherTabs(id);
                }
            },
            isEnabled: () => this.terminals.tabs.length > 1
        });
        commands.registerCommand(C.RENAME, {
            execute: async (tabId?: unknown, name?: unknown) => {
                const id = await this.tabIdArg(tabId);
                const tab = id ? this.terminals.getTab(id) : undefined;
                if (!tab) {
                    return;
                }
                const value = typeof name === 'string' ? name : await this.quickInput.input({
                    title: 'Rename Terminal',
                    value: tab.name,
                    prompt: 'New name (empty: automatic name from the running command)'
                });
                if (value !== undefined) {
                    this.terminals.renameTab(tab.id, value);
                }
            }
        });
        commands.registerCommand(C.RESTART, {
            execute: async (tabId?: unknown) => {
                const id = await this.tabIdArg(tabId);
                if (id) {
                    await this.terminals.restartTab(id);
                }
            }
        });
        commands.registerCommand(C.RESTART_ALL, { execute: () => this.terminals.restartAll() });
        commands.registerCommand(C.RUN_SCRIPT, {
            execute: async (scriptId?: unknown, options?: unknown) => {
                const restart = typeof options === 'object' && options !== null && (options as { restart?: unknown }).restart === true;
                const id = typeof scriptId === 'string' ? scriptId : await this.pickScript();
                if (id) {
                    return this.terminals.runScript(id, { restart });
                }
                return undefined;
            }
        });
        commands.registerCommand(C.OPEN_IN_FOLDER, {
            execute: async (target?: unknown) => {
                const cwd = typeof target === 'string' || target instanceof URI ? await this.directoryOf(target) : undefined;
                return this.terminals.createTab({ cwd, activate: true, focus: true });
            }
        });
    }

    /** Tab id argument, or the active tab. */
    protected async tabIdArg(arg: unknown): Promise<string | undefined> {
        await this.terminals.ensureStarted();
        if (typeof arg === 'string' && this.terminals.getTab(arg)) {
            return arg;
        }
        return this.terminals.activeTabId;
    }

    protected async pickScript(): Promise<string | undefined> {
        await this.terminals.ensureStarted();
        const items = this.terminals.scripts.map(script => ({ label: script.name, description: script.command, detail: script.cwd, id: script.id }));
        if (items.length === 0) {
            await this.quickInput.showQuickPick([{ label: 'No project scripts found' }], { placeholder: 'Run Project Script' });
            return undefined;
        }
        const picked = await this.quickInput.showQuickPick(items, { placeholder: 'Run Project Script' });
        return picked?.id;
    }

    /** An absolute directory path for a URI / URI string / path: files resolve to their folder. */
    protected async directoryOf(target: string | URI): Promise<string | undefined> {
        const uri = target instanceof URI ? target : target.includes('://') ? new URI(target) : URI.fromFilePath(target);
        try {
            const stat = await this.fileService.resolve(uri);
            return (stat.isDirectory ? uri : uri.parent).path.fsPath();
        } catch {
            return uri.path.fsPath();
        }
    }
}
