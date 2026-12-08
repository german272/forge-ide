import { inject, injectable } from '@theia/core/shared/inversify';
import { Command, CommandRegistry } from '@theia/core/lib/common/command';
import { QuickInputService } from '@theia/core/lib/common/quick-pick-service';
import { ForgeTerminalCommands } from '@forge/core';
import type { SplitOrientation } from '../../common/terminal-types.js';
import { ForgeTerminalServiceImpl } from '../service/forge-terminal-service.js';

/** Strip-only commands used by its context menu (args: [tabId]). */
export namespace TerminalStripCommands {
    export const SPLIT_RIGHT: Command = { id: 'forge.terminal.strip.splitRight', label: 'Split Right' };
    export const SPLIT_DOWN: Command = { id: 'forge.terminal.strip.splitDown', label: 'Split Down' };
    export const OPEN_IN_EDITOR: Command = { id: 'forge.terminal.strip.openInEditor', label: 'Open in Editor' };
}

/** What the strip's buttons do. Kept out of the widget so clicks stay one call deep. */
@injectable()
export class TerminalStripActions {

    @inject(ForgeTerminalServiceImpl) protected readonly terminals!: ForgeTerminalServiceImpl;
    @inject(CommandRegistry) protected readonly commands!: CommandRegistry;
    @inject(QuickInputService) protected readonly quickInput!: QuickInputService;

    /** Left click: the click's event.timeStamp starts ForgeMeasure.TerminalPanelOpen / Hide. */
    toggleTab(tabId: string, startTime: number): void {
        this.run(this.terminals.toggleTab(tabId, startTime));
    }

    toggleActive(startTime: number): void {
        const tabId = this.terminals.activeTabId ?? this.terminals.tabs[0]?.id;
        if (tabId) {
            this.toggleTab(tabId, startTime);
        } else {
            this.newTerminal();
        }
    }

    togglePanel(): void {
        this.run(this.terminals.togglePanel());
    }

    closeTab(tabId: string): void {
        this.run(this.terminals.closeTab(tabId));
    }

    /** [+]: a terminal in the project root, shown and focused. */
    newTerminal(): void {
        this.run(this.terminals.createTab({ activate: true, focus: true }));
    }

    /** Arrow next to [+]: pick a shell profile. */
    newTerminalWithProfile(): void {
        this.run((async () => {
            const profiles = await this.terminals.loadProfiles();
            const items = profiles.map(profile => ({
                label: profile.label,
                description: profile.isDefault ? `${profile.path} (default)` : profile.path,
                id: profile.id
            }));
            const picked = await this.quickInput.showQuickPick(items, { placeholder: 'New terminal with shell profile' });
            if (picked) {
                await this.terminals.createTab({ profile: picked.id, activate: true, focus: true });
            }
        })());
    }

    /** "⋯" when the strip overflows: every terminal in a list. */
    pickTerminal(): void {
        this.run((async () => {
            const items = this.terminals.tabs.map(tab => ({ label: tab.name, description: this.terminals.tabActivity(tab.id), id: tab.id }));
            const picked = await this.quickInput.showQuickPick(items, { placeholder: 'Show terminal' });
            if (picked) {
                await this.terminals.activateTab(picked.id, { focus: true });
            }
        })());
    }

    /** Split from the context menu: the panel's split command when it is there, else the service directly. */
    async split(tabId: string, orientation: SplitOrientation): Promise<void> {
        const tab = this.terminals.getTab(tabId);
        if (!tab) {
            return;
        }
        await this.terminals.activateTab(tabId, { focus: true });
        const commandId = orientation === 'horizontal' ? ForgeTerminalCommands.SPLIT_RIGHT : ForgeTerminalCommands.SPLIT_DOWN;
        if (this.commands.getActiveHandler(commandId)) {
            await this.commands.executeCommand(commandId);
        } else {
            const session = await this.terminals.splitSession(tab.activeSessionId, orientation);
            this.terminals.setActiveSession(session.id);
        }
    }

    async openInEditor(tabId: string): Promise<void> {
        this.terminals.selectTab(tabId);
        await this.commands.executeCommand(ForgeTerminalCommands.OPEN_IN_EDITOR, tabId);
    }

    canOpenInEditor(): boolean {
        return !!this.commands.getActiveHandler(ForgeTerminalCommands.OPEN_IN_EDITOR);
    }

    protected run(promise: Promise<unknown>): void {
        promise.catch(error => console.error('Forge: terminal strip action failed', error));
    }
}
