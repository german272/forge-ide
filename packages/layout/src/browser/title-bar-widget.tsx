import * as React from '@theia/core/shared/react';
import { inject, injectable, optional, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { ContextMenuRenderer } from '@theia/core/lib/browser/context-menu-renderer';
import { KeybindingRegistry } from '@theia/core/lib/browser/keybinding';
import { CommandRegistry, CommandService } from '@theia/core/lib/common/command';
import { MAIN_MENU_BAR } from '@theia/core/lib/common/menu';
import { QuickInputService } from '@theia/core/lib/common/quick-pick-service';
import { OS } from '@theia/core/lib/common/os';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { ForgeCommands, ForgeGitCommands, ForgeProjectCommands, ForgeRunCommands } from '@forge/core';
import { tabDropIndex } from '../common/project-tabs-model.js';
import { titleBarControls, trafficLightInset, TitleBarControls } from '../common/window-chrome.js';
import { HotkeyLabels } from './hotkey-labels.js';
import { ProjectTab, ProjectTabsProvider } from './project-tabs-provider.js';
import { RunConfigurationController } from './run-configuration-controller.js';
import { TitleBarBranchProvider } from './title-bar-branch.js';
import { getWindowChromeApi, WindowChromeApi } from './window-chrome-api.js';

export const OPEN_PREFERENCES_COMMAND = 'preferences:open';

/**
 * The 40px Forge title bar replacing the system one:
 *   [traffic lights] ☰ [● project] [+] | [⎇ branch ▾] ········drag········ [run config ▾] ▶ 🐞 ■ | 🔍 ⚙ [— □ ✕]
 * Empty space drags the window (`-webkit-app-region: drag`); controls opt out.
 */
@injectable()
export class ForgeTitleBar extends ReactWidget {

    static readonly ID = 'forge-title-bar';

    @inject(ProjectTabsProvider) protected readonly projects!: ProjectTabsProvider;
    @inject(CommandService) protected readonly commands!: CommandService;
    @inject(CommandRegistry) protected readonly commandRegistry!: CommandRegistry;
    @inject(ContextMenuRenderer) protected readonly contextMenuRenderer!: ContextMenuRenderer;
    @inject(HotkeyLabels) protected readonly hotkeys!: HotkeyLabels;
    @inject(KeybindingRegistry) protected readonly keybindings!: KeybindingRegistry;
    @inject(QuickInputService) protected readonly quickInput!: QuickInputService;
    @inject(WorkspaceService) protected readonly workspaceService!: WorkspaceService;
    @inject(RunConfigurationController) protected readonly runConfigurations!: RunConfigurationController;
    @inject(TitleBarBranchProvider) @optional() protected readonly branchProvider: TitleBarBranchProvider | undefined;

    protected readonly chrome: WindowChromeApi | undefined = getWindowChromeApi();
    protected readonly controls: TitleBarControls = titleBarControls(OS.type() === OS.Type.OSX ? 'darwin' : 'other');
    protected maximized = false;
    /** Id of the project tab being dragged (title bar reordering). */
    protected draggedTabId: string | undefined;
    protected fullScreen = false;
    protected resizeTimer: number | undefined;

    @postConstruct()
    protected init(): void {
        this.id = ForgeTitleBar.ID;
        this.addClass('forge-title-bar');
        this.node.setAttribute('role', 'banner');
        this.node.dataset.controls = this.controls;
        this.toDispose.push(this.projects.onDidChange(() => this.update()));
        this.toDispose.push(this.keybindings.onKeybindingsChanged(() => this.update()));
        this.toDispose.push(this.runConfigurations.onDidChange(() => this.update()));
        if (this.branchProvider) {
            this.toDispose.push(this.branchProvider.onDidChange(() => this.update()));
        }
        const chrome = this.chrome;
        if (chrome) {
            this.maximized = chrome.isMaximized();
            const onMaximizeChange = () => {
                this.maximized = chrome.isMaximized();
                this.update();
            };
            this.toDispose.push(chrome.onWindowEvent('maximize', onMaximizeChange));
            this.toDispose.push(chrome.onWindowEvent('unmaximize', onMaximizeChange));
            if (this.controls === 'traffic-lights') {
                // macOS hides the traffic lights in full screen: give their space back then.
                const onResize = () => {
                    window.clearTimeout(this.resizeTimer);
                    this.resizeTimer = window.setTimeout(() => {
                        const fullScreen = chrome.isFullScreen();
                        if (fullScreen !== this.fullScreen) {
                            this.fullScreen = fullScreen;
                            this.update();
                        }
                    }, 100);
                };
                window.addEventListener('resize', onResize);
                this.toDispose.push({ dispose: () => window.removeEventListener('resize', onResize) });
            }
        }
        this.update();
    }

    protected render(): React.ReactNode {
        const inset = this.controls === 'traffic-lights' && this.chrome ? trafficLightInset(this.fullScreen) : 0;
        return <div className='forge-title-bar-content' style={inset > 0 ? { paddingLeft: inset } : undefined}>
            {this.iconButton('menu', 'Main Menu', event => this.openMainMenu(event.currentTarget), 'forge-title-menu')}
            {this.renderProjectTabs()}
            {this.renderBranch()}
            <div className='forge-title-drag-space' />
            {this.renderRunGroup()}
            <span className='forge-title-separator' aria-hidden='true' />
            {this.iconButton('search', this.hotkeys.tooltip('Search Everywhere', ForgeCommands.SEARCH_EVERYWHERE, undefined, 'Double Shift'),
                () => this.commands.executeCommand(ForgeCommands.SEARCH_EVERYWHERE), 'forge-title-search')}
            {this.iconButton('settings', this.hotkeys.tooltip('Settings', OPEN_PREFERENCES_COMMAND),
                () => this.commands.executeCommand(OPEN_PREFERENCES_COMMAND), 'forge-title-settings')}
            {this.controls === 'window-buttons' && this.chrome && this.renderWindowButtons(this.chrome)}
        </div>;
    }

    protected renderProjectTabs(): React.ReactNode {
        const tabs = this.projects.getTabs();
        return <nav className='forge-project-tabs' aria-label='Open projects'>
            <div role='tablist' className='forge-project-tablist'>
                {tabs.map(tab => this.renderProjectTab(tab))}
            </div>
            {this.iconButton('plus', 'Open Project…', event => this.openRecentProjects(event.currentTarget), 'forge-project-add')}
        </nav>;
    }

    protected renderProjectTab(tab: ProjectTab): React.ReactNode {
        const closable = !!this.projects.close;
        const movable = !!this.projects.move;
        const classes = ['forge-project-tab'];
        if (tab.active) {
            classes.push('forge-active');
        }
        if (tab.state === 'hibernated') {
            classes.push('forge-hibernated');
        }
        const stateLabel = tab.state === 'hibernated' ? ' (sleeping)' : '';
        return <div
            key={tab.id}
            role='tab'
            tabIndex={tab.active ? 0 : -1}
            aria-selected={tab.active}
            className={classes.join(' ')}
            data-project-id={tab.id}
            data-state={tab.state ?? (tab.active ? 'active' : 'warm')}
            title={tab.tooltip + stateLabel}
            draggable={movable}
            onClick={event => this.projects.activate(tab.id, performance.timeOrigin + event.timeStamp)}
            onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    this.projects.activate(tab.id, performance.timeOrigin + event.timeStamp);
                }
            }}
            onMouseDown={event => {
                // Middle click must not start the OS auto-scroll.
                if (event.button === 1) {
                    event.preventDefault();
                }
            }}
            onAuxClick={event => {
                if (event.button === 1 && this.projects.close) {
                    event.preventDefault();
                    this.projects.close(tab.id);
                }
            }}
            onDragStart={event => {
                this.draggedTabId = tab.id;
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('application/x-forge-project', tab.id);
            }}
            onDragEnd={() => this.clearDropMarker()}
            onDragOver={event => {
                if (this.draggedTabId === undefined) {
                    return;
                }
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                this.showDropMarker(event.currentTarget, this.isLeftHalf(event));
            }}
            onDrop={event => {
                event.preventDefault();
                this.dropTab(tab.id, this.isLeftHalf(event));
            }}>
            <span className='forge-project-avatar' style={{ backgroundColor: `var(${tab.colorToken})` }} aria-hidden='true'>
                {tab.avatar ?? (Array.from(tab.name)[0] ?? '?').toUpperCase()}
            </span>
            <span className='forge-project-name'>{tab.name}</span>
            {tab.dirty && <span className='forge-project-indicator forge-project-dirty' title='Uncommitted changes' />}
            {tab.failed && <span className='forge-project-indicator forge-project-failed' title='A background command failed' />}
            {closable && <button type='button' className='forge-project-close' title={`Close ${tab.name}`} aria-label={`Close ${tab.name}`} tabIndex={-1}
                onClick={event => {
                    event.stopPropagation();
                    this.projects.close?.(tab.id);
                }}>
                <span className='forge-icon forge-icon-close' aria-hidden='true' />
            </button>}
        </div>;
    }

    protected isLeftHalf(event: React.DragEvent<HTMLElement>): boolean {
        const rect = event.currentTarget.getBoundingClientRect();
        return event.clientX < rect.left + rect.width / 2;
    }

    protected showDropMarker(target: HTMLElement, before: boolean): void {
        for (const element of Array.from(this.node.querySelectorAll('.forge-drop-before, .forge-drop-after'))) {
            if (element !== target) {
                element.classList.remove('forge-drop-before', 'forge-drop-after');
            }
        }
        target.classList.toggle('forge-drop-before', before);
        target.classList.toggle('forge-drop-after', !before);
    }

    protected clearDropMarker(): void {
        this.draggedTabId = undefined;
        for (const element of Array.from(this.node.querySelectorAll('.forge-drop-before, .forge-drop-after'))) {
            element.classList.remove('forge-drop-before', 'forge-drop-after');
        }
    }

    protected dropTab(overId: string, before: boolean): void {
        const dragged = this.draggedTabId;
        this.clearDropMarker();
        if (dragged === undefined || !this.projects.move) {
            return;
        }
        const ids = this.projects.getTabs().map(tab => tab.id);
        const toIndex = tabDropIndex(ids.indexOf(dragged), ids.indexOf(overId), before);
        if (toIndex !== undefined) {
            this.projects.move(dragged, toIndex);
        }
    }

    /** The current branch of the active project (`⎇ main ↑1 ↓2 ▾`) over the optional TitleBarBranchProvider. */
    protected renderBranch(): React.ReactNode {
        const provider = this.branchProvider;
        const state = provider?.state;
        if (!provider || !state) {
            return undefined;
        }
        const title = this.hotkeys.tooltip(state.tooltip, ForgeGitCommands.BRANCHES);
        return <>
            <span className='forge-title-separator' aria-hidden='true' />
            <button type='button' className='forge-title-button forge-title-branch' title={title} aria-label={title}
                aria-haspopup='dialog' data-branch={state.label}
                onClick={event => provider.open(event.currentTarget)}>
                <span className='forge-icon forge-icon-branch' aria-hidden='true' />
                <span className='forge-title-branch-name'>{state.label}</span>
                {state.ahead > 0 && <span className='forge-title-branch-sync forge-title-branch-ahead'>↑{state.ahead}</span>}
                {state.behind > 0 && <span className='forge-title-branch-sync forge-title-branch-behind'>↓{state.behind}</span>}
                <span className='forge-icon forge-icon-chevron-down' aria-hidden='true' />
            </button>
        </>;
    }

    /** WebStorm run group: [configuration ▾] ▶ 🐞 ■ over the RunConfigurationProvider (project scripts). */
    protected renderRunGroup(): React.ReactNode {
        const view = this.runConfigurations.view;
        if (!view.enabled) {
            const none = 'no project scripts found';
            return <div className='forge-run-group' role='group' aria-label='Run'>
                <button type='button' className='forge-title-button forge-run-config' disabled title={`Run configurations — ${none}`}>
                    <span className='forge-run-config-name'>No configurations</span>
                    <span className='forge-icon forge-icon-chevron-down' aria-hidden='true' />
                </button>
                {this.iconButton('run', `Run — ${none}`, undefined, 'forge-run', true)}
                {this.iconButton('debug', 'Debug — not available yet', undefined, 'forge-debug', true)}
                {this.iconButton('stop', 'Stop', undefined, 'forge-stop', true)}
            </div>;
        }
        const selected = view.selected;
        const name = view.label;
        const state = selected?.running ? 'running' : selected?.failed ? 'error' : 'idle';
        const runTitle = this.hotkeys.tooltip(selected?.running ? `Show '${name}' (Shift+Click: restart)` : `Run '${name}'`, ForgeRunCommands.RUN);
        return <div className='forge-run-group' role='group' aria-label='Run'>
            <button type='button' className='forge-title-button forge-run-config' data-state={state}
                title={selected?.detail ? `${name}: ${selected.detail}` : name} aria-haspopup='listbox'
                onClick={event => this.runConfigurations.toggleMenu(event.currentTarget)}>
                {state !== 'idle' && <span className='forge-run-config-state' aria-hidden='true'>{state === 'running' ? '◉' : '✕'}</span>}
                <span className='forge-run-config-name'>{name}</span>
                <span className='forge-icon forge-icon-chevron-down' aria-hidden='true' />
            </button>
            {this.iconButton('run', runTitle, event => this.runConfigurations.run(event.shiftKey), 'forge-run')}
            {this.iconButton('debug', 'Debug — not available yet', undefined, 'forge-debug', true)}
            {this.iconButton('stop', this.hotkeys.tooltip(`Stop '${name}'`, ForgeRunCommands.STOP), () => this.runConfigurations.stop(), 'forge-stop', !view.canStop)}
        </div>;
    }

    protected renderWindowButtons(chrome: WindowChromeApi): React.ReactNode {
        return <div className='forge-window-buttons' role='group' aria-label='Window'>
            {this.iconButton('minimize', 'Minimize', () => chrome.minimize(), 'forge-window-minimize')}
            {this.iconButton('maximize', this.maximized ? 'Restore' : 'Maximize',
                () => this.maximized ? chrome.unMaximize() : chrome.maximize(), 'forge-window-maximize')}
            {this.iconButton('close', 'Close', () => chrome.close(), 'forge-window-close')}
        </div>;
    }

    protected iconButton(icon: string, title: string, onClick: ((event: React.MouseEvent<HTMLButtonElement>) => void) | undefined, className: string, disabled = false): React.ReactNode {
        return <button type='button' className={`forge-title-button forge-title-icon-button ${className}`} title={title} aria-label={title} disabled={disabled} onClick={onClick}>
            <span className={`forge-icon forge-icon-${icon}`} aria-hidden='true' />
        </button>;
    }

    protected openMainMenu(button: HTMLElement): void {
        const rect = button.getBoundingClientRect();
        this.contextMenuRenderer.render({ menuPath: MAIN_MENU_BAR, anchor: { x: rect.left, y: rect.bottom }, context: button });
    }

    protected async openRecentProjects(button: HTMLElement): Promise<void> {
        if (this.commandRegistry.getCommand(ForgeProjectCommands.OPEN_RECENT)) {
            // Stage 4: the Recent Projects popup of packages/projects, anchored under [+].
            const rect = button.getBoundingClientRect();
            await this.commands.executeCommand(ForgeProjectCommands.OPEN_RECENT, { x: rect.left, y: rect.bottom + 4 });
            return;
        }
        // Stand-alone window without packages/projects. Not needed at startup: loaded on the first click only.
        const { showRecentProjects } = await import('./recent-projects.js');
        await showRecentProjects({ quickInput: this.quickInput, workspaceService: this.workspaceService, commands: this.commands });
    }
}
