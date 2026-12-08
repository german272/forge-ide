import { BaseWidget, Message } from '@theia/core/lib/browser/widgets/widget';
import { codicon } from '@theia/core/lib/browser/widgets/widget';
import { MessageService } from '@theia/core/lib/common/message-service';
import type { PluginProfilerSnapshot } from '../../../common/profiler-protocol.js';
import type { ForgePluginProfilerClient } from '../profiler-client.js';
import type { ForgePluginProjectEnablement } from '../project-enablement.js';
import {
    buildRows, formatMb, formatMs, hostSummary, PROFILER_COLUMNS, ProfilerColumn, ProfilerRow, profileSummary, sortRows, stateLabel
} from './profiler-rows.js';
import { VirtualRows } from './virtual-rows.js';

export const PLUGIN_PROFILER_VIEW_ID = 'forge-plugin-profiler';
const REFRESH_MS = 3_000;

export interface ProfilerViewServices {
    readonly client: ForgePluginProfilerClient;
    readonly enablement: ForgePluginProjectEnablement;
    readonly messages: MessageService;
}

function themePx(name: string, fallback: number): number {
    const value = parseFloat(getComputedStyle(document.body).getPropertyValue(name));
    return Number.isFinite(value) && value > 0 ? value : fallback;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) {
        node.textContent = text;
    }
    return node;
}

/**
 * The Plugin Profiler (editor area): this project's plugins with load / activation times, CPU, heap growth and
 * errors, the plugin host's memory, a sampling CPU profile on demand and per-row "Disable for This Project".
 * Refreshes every few seconds while visible.
 */
export class PluginProfilerView extends BaseWidget {

    protected snapshot: PluginProfilerSnapshot = { available: false, plugins: [] };
    protected rows: ProfilerRow[] = [];
    protected sortColumn: ProfilerColumn = 'activate';
    protected sortDescending = true;
    protected recording = false;
    protected timer: ReturnType<typeof setInterval> | undefined;
    protected loading: Promise<void> | undefined;

    protected readonly hostLine: HTMLElement;
    protected readonly profileLine: HTMLElement;
    protected readonly recordButton: HTMLButtonElement;
    protected readonly header: HTMLElement;
    protected readonly list: VirtualRows;
    protected readonly empty: HTMLElement;

    constructor(protected readonly services: ProfilerViewServices) {
        super();
        this.id = PLUGIN_PROFILER_VIEW_ID;
        this.title.label = 'Plugin Profiler';
        this.title.caption = 'Plugin Profiler: activation time, CPU and memory of this project\'s plugins';
        this.title.iconClass = codicon('pulse');
        this.title.closable = true;
        this.addClass('forge-plugin-profiler');
        this.node.tabIndex = -1;

        const toolbar = el('div', 'forge-plugin-profiler-toolbar');
        const refresh = el('button', 'theia-button secondary forge-plugin-profiler-refresh', 'Refresh');
        refresh.addEventListener('click', () => this.refresh());
        this.recordButton = el('button', 'theia-button forge-plugin-profiler-record', 'Record CPU Profile (10 s)');
        this.recordButton.addEventListener('click', () => this.record(10));
        this.hostLine = el('span', 'forge-plugin-profiler-host');
        toolbar.append(this.recordButton, refresh, this.hostLine);

        this.profileLine = el('div', 'forge-plugin-profiler-profile');
        this.profileLine.hidden = true;

        this.header = el('div', 'forge-plugin-profiler-header forge-plugin-profiler-grid');
        this.header.setAttribute('role', 'row');
        for (const info of PROFILER_COLUMNS) {
            const cell = el('div', `forge-plugin-profiler-cell${info.numeric ? ' numeric' : ''}`, info.label);
            cell.dataset.column = info.column;
            cell.setAttribute('role', 'columnheader');
            cell.addEventListener('click', () => this.sortBy(info.column, info.numeric));
            this.header.append(cell);
        }
        this.header.append(el('div', 'forge-plugin-profiler-cell'));

        this.list = new VirtualRows({
            className: 'forge-plugin-profiler-rows',
            rowHeight: themePx('--forge-row-height', 24),
            renderRow: index => this.renderRow(this.rows[index])
        });
        this.toDispose.push(this.list);
        this.empty = el('div', 'forge-plugin-profiler-empty');
        this.empty.hidden = true;

        this.node.append(toolbar, this.profileLine, this.header, this.list.node, this.empty);
        this.toDispose.push(this.services.enablement.onDidChange(() => this.render()));
    }

    /** Loads a new snapshot (one at a time). */
    refresh(): Promise<void> {
        if (!this.loading) {
            this.loading = this.services.client.getSnapshot()
                .then(snapshot => this.showSnapshot(snapshot))
                .catch(error => console.warn('Forge Plugin Profiler: no snapshot', error))
                .finally(() => this.loading = undefined);
        }
        return this.loading;
    }

    async record(seconds: number): Promise<PluginProfilerSnapshot> {
        if (this.recording) {
            throw new Error('A CPU profile is already being recorded');
        }
        this.recording = true;
        this.recordButton.disabled = true;
        this.recordButton.textContent = `Recording… (${seconds} s)`;
        this.node.dataset.recording = 'true';
        try {
            const snapshot = await this.services.client.recordCpuProfile(seconds);
            this.showSnapshot(snapshot);
            return snapshot;
        } catch (error) {
            this.services.messages.error(`Plugin Profiler: could not record a CPU profile: ${error instanceof Error ? error.message : String(error)}`);
            throw error;
        } finally {
            this.recording = false;
            this.recordButton.disabled = false;
            this.recordButton.textContent = 'Record CPU Profile (10 s)';
            delete this.node.dataset.recording;
        }
    }

    protected showSnapshot(snapshot: PluginProfilerSnapshot): void {
        this.snapshot = snapshot;
        this.render();
    }

    protected render(): void {
        const snapshot = this.snapshot;
        this.rows = sortRows(buildRows(snapshot, this.services.enablement.disabledForProject()), this.sortColumn, this.sortDescending);
        this.hostLine.textContent = hostSummary(snapshot);
        this.node.dataset.available = String(snapshot.available);
        const profile = profileSummary(snapshot);
        this.profileLine.hidden = !profile;
        this.profileLine.textContent = profile ?? '';
        this.node.dataset.hasProfile = String(!!profile);
        for (const cell of Array.from(this.header.children) as HTMLElement[]) {
            const column = cell.dataset.column;
            cell.classList.toggle('sorted', column === this.sortColumn);
            cell.classList.toggle('descending', column === this.sortColumn && this.sortDescending);
        }
        this.empty.hidden = this.rows.length > 0;
        this.empty.textContent = this.rows.length > 0 ? '' : 'No plugins in this project.';
        this.list.setCount(this.rows.length);
    }

    protected sortBy(column: ProfilerColumn, numeric: boolean): void {
        if (this.sortColumn === column) {
            this.sortDescending = !this.sortDescending;
        } else {
            this.sortColumn = column;
            this.sortDescending = numeric;
        }
        this.render();
    }

    protected renderRow(row: ProfilerRow | undefined): HTMLElement {
        const node = el('div', 'forge-plugin-profiler-row forge-plugin-profiler-grid');
        node.setAttribute('role', 'row');
        if (!row) {
            return node;
        }
        node.dataset.pluginId = row.id;
        node.dataset.state = row.state;
        const cells: Array<[ProfilerColumn, string, boolean]> = [
            ['plugin', row.version ? `${row.id} ${row.version}` : row.id, false],
            ['state', stateLabel(row), false],
            ['load', formatMs(row.loadMs), true],
            ['activate', formatMs(row.activateMs), true],
            ['cpu', formatMs(row.cpuMs), true],
            ['heap', formatMb(row.heapDeltaMb), true],
            ['profile', formatMs(row.profileMs), true],
            ['error', row.error ?? '', false]
        ];
        for (const [column, text, numeric] of cells) {
            const cell = el('div', `forge-plugin-profiler-cell${numeric ? ' numeric' : ''}`, text);
            cell.dataset.column = column;
            cell.title = text;
            node.append(cell);
        }
        const actions = el('div', 'forge-plugin-profiler-cell forge-plugin-profiler-actions');
        if (this.services.enablement.projectId) {
            const disabled = this.services.enablement.isDisabledForProject(row.id);
            const button = el('button', `theia-button secondary forge-plugin-profiler-${disabled ? 'enable' : 'disable'}`,
                disabled ? 'Enable for This Project' : 'Disable for This Project');
            button.addEventListener('click', () => {
                this.services.enablement.setDisabledForProject(row.id, !disabled).catch(error =>
                    this.services.messages.error(`Could not change ${row.id}: ${error instanceof Error ? error.message : String(error)}`));
            });
            actions.append(button);
        }
        node.append(actions);
        return node;
    }

    protected override onAfterShow(message: Message): void {
        super.onAfterShow(message);
        this.refresh();
        if (this.timer === undefined) {
            this.timer = setInterval(() => {
                if (this.isVisible && !this.recording) {
                    this.refresh();
                }
            }, REFRESH_MS);
        }
    }

    protected override onBeforeHide(message: Message): void {
        super.onBeforeHide(message);
        this.stopTimer();
    }

    protected override onActivateRequest(message: Message): void {
        super.onActivateRequest(message);
        this.node.focus();
    }

    override dispose(): void {
        this.stopTimer();
        super.dispose();
    }

    protected stopTimer(): void {
        if (this.timer !== undefined) {
            clearInterval(this.timer);
            this.timer = undefined;
        }
    }
}
