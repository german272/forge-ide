import { BaseWidget, Message, Widget } from '@theia/core/lib/browser/widgets/widget';
import { ForgePluginCommands } from '@forge/core';
import { comparePluginVersions } from '../../../common/window/engine-compat.js';
import { buildInstalledRows, nextPluginRow, PluginGroup, queryText } from '../../../common/window/plugin-list.js';
import { PLUGINS_WINDOW_WIDGET_ID } from '../../../common/window/plugins-window-commands.js';
import type { PluginsWindowOpenArgs, PluginsWindowTab } from '../../../common/window/plugins-window-protocol.js';
import { findUnsupportedExtensions, UnsupportedExtension } from '../../../common/window/unsupported-extensions.js';
import type { PluginsWindowView } from '../plugins-window-api.js';
import { actionButton, codicon, element, errorMessage, listen, pluginIcon, themePx } from './dom.js';
import type { InstalledPlugin, PluginsCatalog, RegistryPlugin } from './plugins-catalog.js';
import type { PluginOperations } from './plugin-operations.js';
import type { PluginsServices } from './plugins-services.js';
import { VirtualRows } from './virtual-rows.js';

type Row =
    | { readonly kind: 'group'; readonly group: PluginGroup; readonly label: string; readonly count: number }
    | { readonly kind: 'installed'; readonly id: string; readonly group: PluginGroup }
    | { readonly kind: 'recommended'; readonly id: string }
    | { readonly kind: 'registry'; readonly plugin: RegistryPlugin }
    | { readonly kind: 'unsupported'; readonly entry: UnsupportedExtension }
    | { readonly kind: 'message'; readonly text: string };

function rowKey(row: Row): string | undefined {
    switch (row.kind) {
        case 'installed': return `installed:${row.id}`;
        case 'recommended': return `recommended:${row.id}`;
        case 'registry': return `registry:${row.plugin.id}`;
        case 'unsupported': return `unsupported:${row.entry.ids[0]}`;
        default: return undefined;
    }
}

const SEARCH_DEBOUNCE_MS = 300;

const PLACEHOLDERS: Readonly<Record<PluginsWindowTab, string>> = {
    marketplace: 'Search Open VSX',
    installed: 'Search installed plugins (@builtin, @user, @enabled, @disabled, @recommended)'
};

function formatCount(count: number | undefined): string | undefined {
    if (count === undefined) {
        return undefined;
    }
    return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(count);
}

/**
 * The Plugins window (WebStorm's Settings › Plugins as an editor tab): tabs Marketplace (Open VSX) and Installed
 * (Enabled / Disabled / Disabled for This Project / Recommended), a virtualized list on the left and the details of
 * the selected plugin on the right (description, version, publisher, compatibility, activation time, README).
 */
export class PluginsWidget extends BaseWidget implements PluginsWindowView {

    protected tab: PluginsWindowTab = 'installed';
    protected readonly queries: Record<PluginsWindowTab, string> = { marketplace: '', installed: '' };
    protected rows: Row[] = [];
    protected selectedKey: string | undefined;

    protected marketplaceResults: RegistryPlugin[] | undefined;
    protected marketplaceError: string | undefined;
    protected marketplaceQuery: string | undefined;
    protected searchToken = 0;
    protected searchTimer: ReturnType<typeof setTimeout> | undefined;
    protected detailsToken = 0;
    protected readonly recommendedInfo = new Map<string, RegistryPlugin | null>();

    protected readonly list: VirtualRows;
    protected readonly tabButtons: Record<PluginsWindowTab, HTMLButtonElement>;
    protected readonly searchInput = element('input', 'theia-input forge-plugins-search-input');
    protected readonly banner = element('div', 'forge-plugins-reload-banner');
    protected readonly emptyNode = element('div', 'forge-plugins-empty');
    protected readonly details = element('div', 'forge-plugins-details');

    constructor(
        protected readonly services: PluginsServices,
        protected readonly catalog: PluginsCatalog,
        protected readonly operations: PluginOperations
    ) {
        super();
        this.id = PLUGINS_WINDOW_WIDGET_ID;
        this.title.label = 'Plugins';
        this.title.caption = 'Plugins: Marketplace and Installed';
        this.title.closable = true;
        this.title.iconClass = 'codicon codicon-extensions';
        this.addClass('forge-plugins-window');
        this.node.tabIndex = -1;

        this.list = new VirtualRows({
            className: 'forge-plugins-list',
            rowHeight: Math.round(themePx('--forge-row-height', 22) * 2),
            renderRow: index => this.renderRow(index),
            ariaLabel: 'Plugins'
        });
        this.toDispose.push(this.list);

        const header = element('div', 'forge-plugins-header');
        const tabs = element('div', 'forge-plugins-tabs');
        tabs.setAttribute('role', 'tablist');
        this.tabButtons = {
            marketplace: this.createTabButton('marketplace', 'Marketplace'),
            installed: this.createTabButton('installed', 'Installed')
        };
        tabs.append(this.tabButtons.marketplace, this.tabButtons.installed);
        const search = element('div', 'forge-plugins-search');
        search.append(codicon('search', 'forge-plugins-search-icon'), this.searchInput);
        this.searchInput.type = 'search';
        this.searchInput.spellcheck = false;
        this.searchInput.dataset.role = 'search';
        const vsix = actionButton('install-vsix', '', { secondary: true, title: 'Install Plugin from VSIX…' });
        vsix.classList.add('forge-plugins-icon-button');
        vsix.append(codicon('desktop-download'));
        header.append(tabs, search, vsix);

        const bannerText = element('span', 'forge-plugins-reload-text', 'Some plugin changes apply after the project reloads.');
        const reload = actionButton('reload-project', 'Reload Project');
        this.banner.append(codicon('info'), bannerText, reload);

        const left = element('div', 'forge-plugins-left');
        left.append(this.list.node, this.emptyNode);
        const body = element('div', 'forge-plugins-body');
        body.append(left, this.details);
        this.node.append(header, this.banner, body);

        listen(this.toDispose, this.searchInput, 'input', () => this.onQueryInput());
        listen(this.toDispose, this.searchInput, 'keydown', event => {
            if (event.key === 'ArrowDown') {
                event.preventDefault();
                this.list.node.focus();
                this.moveSelection(1);
            }
        });
        listen(this.toDispose, vsix, 'click', () => this.services.commands.executeCommand(ForgePluginCommands.INSTALL_VSIX));
        listen(this.toDispose, reload, 'click', () => this.operations.reloadProject());
        listen(this.toDispose, this.list.node, 'mousedown', event => {
            const index = this.list.indexAt(event.target);
            const key = index >= 0 ? rowKey(this.rows[index]) : undefined;
            if (key) {
                this.select(key);
            }
        });
        listen(this.toDispose, this.list.node, 'keydown', event => this.onListKey(event));
        listen(this.toDispose, this.details, 'click', event => this.onDetailsClick(event));

        this.toDispose.push(catalog.onDidChange(() => this.refresh()));
        this.toDispose.push(operations.onDidChangeBusy(() => this.refresh()));
        this.toDispose.push({ dispose: () => clearTimeout(this.searchTimer) });
        this.setTab('installed');
    }

    applyArgs(args: PluginsWindowOpenArgs): void {
        const tab = args.tab ?? this.tab;
        if (args.query !== undefined) {
            this.queries[tab] = args.query;
        }
        this.setTab(tab);
        this.searchInput.focus();
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.searchInput.focus();
    }

    protected override onAfterShow(msg: Message): void {
        super.onAfterShow(msg);
        this.list.refresh();
    }

    protected override onResize(msg: Widget.ResizeMessage): void {
        super.onResize(msg);
        this.list.refresh();
    }

    protected createTabButton(tab: PluginsWindowTab, label: string): HTMLButtonElement {
        const node = element('button', 'forge-plugins-tab', label);
        node.type = 'button';
        node.dataset.tabButton = tab;
        node.setAttribute('role', 'tab');
        listen(this.toDispose, node, 'click', () => this.setTab(tab));
        return node;
    }

    protected setTab(tab: PluginsWindowTab): void {
        this.tab = tab;
        this.node.dataset.tab = tab;
        for (const [name, button] of Object.entries(this.tabButtons)) {
            const selected = name === tab;
            button.classList.toggle('selected', selected);
            button.setAttribute('aria-selected', String(selected));
        }
        this.searchInput.value = this.queries[tab];
        this.searchInput.placeholder = PLACEHOLDERS[tab];
        this.selectedKey = undefined;
        if (tab === 'marketplace') {
            this.searchMarketplace(true);
        }
        this.refresh();
    }

    protected onQueryInput(): void {
        this.queries[this.tab] = this.searchInput.value;
        if (this.tab === 'marketplace') {
            clearTimeout(this.searchTimer);
            this.searchTimer = setTimeout(() => this.searchMarketplace(false), SEARCH_DEBOUNCE_MS);
        }
        this.refresh();
    }

    protected searchMarketplace(onlyIfChanged: boolean): void {
        const text = queryText(this.queries.marketplace);
        if (onlyIfChanged && text === this.marketplaceQuery && (this.marketplaceResults || this.marketplaceError)) {
            return;
        }
        this.marketplaceQuery = text;
        this.marketplaceResults = undefined;
        this.marketplaceError = undefined;
        const token = ++this.searchToken;
        this.catalog.search(text).then(results => {
            if (token === this.searchToken) {
                this.marketplaceResults = results;
                this.refresh();
            }
        }, error => {
            if (token === this.searchToken) {
                this.marketplaceError = errorMessage(error);
                this.refresh();
            }
        });
    }

    protected buildRows(): Row[] {
        if (this.tab === 'installed') {
            const rows = buildInstalledRows([...this.catalog.installed.values()],
                this.catalog.recommendedIds.map(id => ({ id, ...this.recommendedSummary(id) })), this.queries.installed);
            return rows.map(row => row.kind === 'group' ? row : row.group === 'recommended'
                ? { kind: 'recommended', id: row.id }
                : { kind: 'installed', id: row.id, group: row.group });
        }
        const rows: Row[] = findUnsupportedExtensions(this.queries.marketplace).map(entry => ({ kind: 'unsupported', entry }));
        if (!this.catalog.registryAvailable) {
            rows.push({ kind: 'message', text: 'Open VSX is not available in this build.' });
        } else if (this.marketplaceError) {
            rows.push({ kind: 'message', text: `Search failed: ${this.marketplaceError}` });
        } else if (!this.marketplaceResults) {
            rows.push({ kind: 'message', text: 'Searching Open VSX…' });
        } else {
            const unsupportedIds = new Set(rows.flatMap(row => row.kind === 'unsupported' ? row.entry.ids : []));
            for (const plugin of this.marketplaceResults) {
                if (!unsupportedIds.has(plugin.id)) {
                    rows.push({ kind: 'registry', plugin });
                }
            }
            if (rows.length === 0) {
                rows.push({ kind: 'message', text: 'Nothing found on Open VSX.' });
            }
        }
        return rows;
    }

    protected recommendedSummary(id: string): { displayName?: string; description?: string; publisher?: string } {
        const info = this.recommendedInfo.get(id);
        if (info === undefined) {
            this.recommendedInfo.set(id, null);
            this.catalog.resolveRegistryPlugin(id).then(plugin => {
                if (plugin) {
                    this.recommendedInfo.set(id, plugin);
                    this.refresh();
                }
            }, () => undefined);
            return {};
        }
        return info ? { displayName: info.displayName, description: info.description, publisher: info.publisher } : {};
    }

    /** Rebuilds the rows, keeps the selection (or selects the first plugin) and re-renders the details. */
    protected refresh(): void {
        if (this.isDisposed) {
            return;
        }
        this.rows = this.buildRows();
        let index = this.selectedKey ? this.rows.findIndex(row => rowKey(row) === this.selectedKey) : -1;
        if (index < 0) {
            index = nextPluginRow(this.rows.map(row => ({ kind: rowKey(row) ? 'plugin' : 'group' })), -1, 1);
            this.selectedKey = index >= 0 ? rowKey(this.rows[index]) : undefined;
        }
        this.node.dataset.rows = String(this.rows.length);
        this.list.setCount(this.rows.length);
        const empty = this.rows.length === 0;
        this.emptyNode.textContent = empty ? (this.queries.installed ? 'No installed plugins match the search.' : 'No plugins.') : '';
        this.emptyNode.hidden = !empty;
        this.banner.hidden = !this.catalog.needsReload;
        this.renderDetails();
    }

    protected select(key: string): void {
        if (key === this.selectedKey) {
            return;
        }
        this.selectedKey = key;
        this.list.refresh();
        this.renderDetails();
        const index = this.rows.findIndex(row => rowKey(row) === key);
        this.list.scrollToIndex(index);
    }

    protected moveSelection(direction: 1 | -1): void {
        const kinds = this.rows.map(row => ({ kind: rowKey(row) ? 'plugin' : 'group' }));
        const current = this.selectedKey ? this.rows.findIndex(row => rowKey(row) === this.selectedKey) : -1;
        const next = nextPluginRow(kinds, current, direction);
        const key = next >= 0 ? rowKey(this.rows[next]) : undefined;
        if (key) {
            this.select(key);
        }
    }

    protected onListKey(event: KeyboardEvent): void {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            this.moveSelection(event.key === 'ArrowDown' ? 1 : -1);
        } else if (event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            const keys = this.rows.map(rowKey).filter((key): key is string => !!key);
            const key = event.key === 'Home' ? keys[0] : keys[keys.length - 1];
            if (key) {
                this.select(key);
            }
        }
    }

    // ---- list rows ----

    protected renderRow(index: number): HTMLElement {
        const row = this.rows[index];
        if (row.kind === 'group') {
            const node = element('div', 'forge-plugins-group');
            node.dataset.group = row.group;
            node.append(element('span', 'forge-plugins-group-label', row.label), element('span', 'forge-plugins-group-count', String(row.count)));
            return node;
        }
        if (row.kind === 'message') {
            return element('div', 'forge-plugins-message', row.text);
        }
        const node = element('div', 'forge-plugins-row');
        node.setAttribute('role', 'option');
        const key = rowKey(row);
        const selected = key === this.selectedKey;
        node.classList.toggle('selected', selected);
        node.setAttribute('aria-selected', String(selected));
        switch (row.kind) {
            case 'installed': {
                const plugin = this.catalog.installed.get(row.id);
                node.dataset.pluginId = row.id;
                node.dataset.group = row.group;
                if (plugin) {
                    this.fillRow(node, plugin.iconUrl, plugin.displayName, plugin.version, plugin.description, this.installedBadges(plugin));
                }
                break;
            }
            case 'recommended': {
                const info = this.recommendedInfo.get(row.id) ?? undefined;
                node.dataset.pluginId = row.id;
                node.dataset.group = 'recommended';
                this.fillRow(node, info?.iconUrl, info?.displayName ?? row.id, info?.version, info?.description ?? row.id, ['Recommended']);
                break;
            }
            case 'registry': {
                const { plugin } = row;
                node.dataset.pluginId = plugin.id;
                node.dataset.source = 'marketplace';
                this.fillRow(node, plugin.iconUrl, plugin.displayName, plugin.version, plugin.description, this.registryBadges(plugin));
                break;
            }
            case 'unsupported': {
                node.dataset.unsupportedId = row.entry.ids[0];
                node.classList.add('unsupported');
                this.fillRow(node, undefined, row.entry.name, undefined, 'Not available in Forge: see the open alternative', ['Not available in Forge']);
                break;
            }
        }
        return node;
    }

    protected fillRow(node: HTMLElement, iconUrl: string | undefined, name: string, version: string | undefined, description: string, badges: readonly string[]): void {
        const text = element('div', 'forge-plugins-row-text');
        const first = element('div', 'forge-plugins-row-title');
        first.append(element('span', 'forge-plugins-row-name', name));
        if (version) {
            first.append(element('span', 'forge-plugins-row-version', version));
        }
        for (const badge of badges) {
            const badgeNode = element('span', 'forge-plugins-badge', badge);
            badgeNode.dataset.badge = badge.toLowerCase().replace(/[^a-z]+/g, '-');
            first.append(badgeNode);
        }
        const second = element('div', 'forge-plugins-row-description', description);
        second.title = description;
        text.append(first, second);
        node.append(pluginIcon(iconUrl, 'forge-plugins-row-icon'), text);
    }

    protected installedBadges(plugin: InstalledPlugin): string[] {
        const badges: string[] = [];
        if (plugin.builtin) {
            badges.push('Built-in');
        }
        if (!plugin.compatibility.compatible) {
            badges.push('Incompatible');
        }
        if (this.operations.isBusy(plugin.id)) {
            badges.push('Working…');
        }
        return badges;
    }

    protected registryBadges(plugin: RegistryPlugin): string[] {
        const badges: string[] = [];
        const installed = this.catalog.installed.get(plugin.id);
        if (installed) {
            badges.push(comparePluginVersions(plugin.version, installed.version) > 0 && !installed.builtin ? 'Update' : 'Installed');
        }
        if (!plugin.compatible) {
            badges.push('Incompatible');
        }
        return badges;
    }

    // ---- details pane ----

    protected selectedRow(): Row | undefined {
        return this.selectedKey ? this.rows.find(row => rowKey(row) === this.selectedKey) : undefined;
    }

    protected renderDetails(): void {
        const token = ++this.detailsToken;
        const row = this.selectedRow();
        this.details.replaceChildren();
        delete this.details.dataset.pluginId;
        delete this.details.dataset.unsupportedId;
        if (!row) {
            this.details.append(element('div', 'forge-plugins-details-empty', 'Select a plugin to see its details.'));
            return;
        }
        switch (row.kind) {
            case 'installed': {
                const plugin = this.catalog.installed.get(row.id);
                if (plugin) {
                    this.renderInstalledDetails(plugin, token);
                }
                break;
            }
            case 'recommended': {
                const info = this.recommendedInfo.get(row.id);
                if (info) {
                    this.renderRegistryDetails(info, token, 'Recommended for this project');
                } else {
                    this.details.dataset.pluginId = row.id;
                    this.details.append(element('div', 'forge-plugins-details-empty', `${row.id}: loading details from Open VSX…`));
                    this.catalog.resolveRegistryPlugin(row.id).then(plugin => {
                        if (token === this.detailsToken) {
                            if (plugin) {
                                this.recommendedInfo.set(row.id, plugin);
                                this.refresh();
                            } else {
                                this.details.replaceChildren(element('div', 'forge-plugins-details-empty', `${row.id} was not found on Open VSX.`));
                            }
                        }
                    }, error => {
                        if (token === this.detailsToken) {
                            this.details.replaceChildren(element('div', 'forge-plugins-details-empty', `${row.id}: ${errorMessage(error)}`));
                        }
                    });
                }
                break;
            }
            case 'registry':
                this.renderRegistryDetails(row.plugin, token);
                break;
            case 'unsupported':
                this.renderUnsupportedDetails(row.entry);
                break;
        }
    }

    protected detailsHeader(iconUrl: string | undefined, name: string, meta: readonly (string | undefined)[], badges: readonly string[]): HTMLElement {
        const header = element('div', 'forge-plugins-details-header');
        const text = element('div', 'forge-plugins-details-heading');
        text.append(element('div', 'forge-plugins-details-name', name));
        text.append(element('div', 'forge-plugins-details-meta', meta.filter((part): part is string => !!part).join(' · ')));
        if (badges.length > 0) {
            const badgeRow = element('div', 'forge-plugins-details-badges');
            for (const badge of badges) {
                const node = element('span', 'forge-plugins-badge', badge);
                node.dataset.badge = badge.toLowerCase().replace(/[^a-z]+/g, '-');
                badgeRow.append(node);
            }
            text.append(badgeRow);
        }
        header.append(pluginIcon(iconUrl, 'forge-plugins-details-icon'), text);
        return header;
    }

    protected renderInstalledDetails(plugin: InstalledPlugin, token: number): void {
        this.details.dataset.pluginId = plugin.id;
        this.details.dataset.state = plugin.disabledGlobally ? 'disabled' : plugin.disabledForProject ? 'disabledForProject' : 'enabled';
        this.details.dataset.loaded = String(plugin.loaded);
        const badges = this.installedBadges(plugin);
        if (plugin.disabledGlobally) {
            badges.push('Disabled');
        } else if (plugin.disabledForProject) {
            badges.push('Disabled for This Project');
        }
        this.details.append(this.detailsHeader(plugin.iconUrl, plugin.displayName, [plugin.publisher, plugin.version, plugin.id], badges));

        const busy = this.operations.isBusy(plugin.id);
        const actions = element('div', 'forge-plugins-details-actions');
        const update = actionButton('update', 'Update', { disabled: busy });
        update.hidden = true;
        if (!plugin.builtin) {
            actions.append(update, actionButton('uninstall', 'Uninstall', { secondary: true, disabled: busy }));
        }
        actions.append(plugin.disabledGlobally
            ? actionButton('enable', 'Enable', { disabled: busy })
            : actionButton('disable', 'Disable', { secondary: true, disabled: busy }));
        if (this.catalog.perProject && !plugin.disabledGlobally) {
            actions.append(plugin.disabledForProject
                ? actionButton('enable-project', 'Enable for This Project', { disabled: busy })
                : actionButton('disable-project', 'Disable for This Project', { secondary: true, disabled: busy }));
        }
        this.details.append(actions);

        if (!plugin.compatibility.compatible) {
            this.details.append(this.compatibilityNote(plugin.compatibility.required));
        }
        const status = element('div', 'forge-plugins-details-status');
        this.details.append(status);
        if (plugin.description) {
            this.details.append(element('p', 'forge-plugins-details-description', plugin.description));
        }
        const readme = element('div', 'forge-plugins-readme');
        this.details.append(readme);

        if (!plugin.builtin && this.catalog.registryAvailable) {
            this.catalog.resolveRegistryPlugin(plugin.id).then(latest => {
                if (token === this.detailsToken && latest && comparePluginVersions(latest.version, plugin.version) > 0) {
                    update.hidden = false;
                    update.textContent = `Update to ${latest.version}`;
                    update.dataset.version = latest.version;
                }
            }, () => undefined);
        }
        this.renderActivation(plugin, status, token);
        if (plugin.readmePath) {
            this.renderReadme(readme, `installed:${plugin.versionedId}`, { local: plugin.readmePath }, token);
        }
    }

    protected renderActivation(plugin: InstalledPlugin, status: HTMLElement, token: number): void {
        const parts: HTMLElement[] = [];
        if (!plugin.loaded && !plugin.disabledGlobally && !plugin.disabledForProject) {
            parts.push(element('span', 'forge-plugins-status-item', 'Not running in this project until it reloads'));
        }
        status.append(...parts);
        const profiler = this.services.profiler;
        if (!profiler || !plugin.loaded) {
            return;
        }
        profiler.getSnapshot().then(snapshot => {
            if (token !== this.detailsToken || !snapshot.available) {
                return;
            }
            const record = snapshot.plugins.find(candidate => candidate.id === plugin.id);
            const text = !record ? 'Not activated yet'
                : record.state === 'failed' ? `Activation failed: ${record.error ?? 'unknown error'}`
                    : record.state === 'activated' ? `Activated in ${Math.round((record.loadMs ?? 0) + (record.activateMs ?? 0))} ms`
                        + (record.loadMs !== undefined ? ` (load ${Math.round(record.loadMs)} ms)` : '')
                        : record.state === 'activating' ? 'Activating…' : 'Loaded';
            const item = element('span', 'forge-plugins-status-item', text);
            item.dataset.activation = record?.state ?? 'inactive';
            status.append(item);
            if (this.services.commands.getCommand(ForgePluginCommands.OPEN_PROFILER)) {
                const link = element('a', 'forge-plugins-link', 'Plugin Profiler');
                link.dataset.action = 'open-profiler';
                link.tabIndex = 0;
                status.append(link);
            }
        }, () => undefined);
    }

    protected compatibilityNote(required: string | undefined): HTMLElement {
        const note = element('div', 'forge-plugins-compat-note');
        note.dataset.badge = 'incompatible';
        note.append(codicon('warning'), element('span', undefined,
            `Requires VS Code API ${required ?? 'newer than supported'}; Forge supports ${this.catalog.supportedApi}. Some features may not work.`));
        return note;
    }

    protected renderRegistryDetails(plugin: RegistryPlugin, token: number, subtitle?: string): void {
        this.details.dataset.pluginId = plugin.id;
        const installed = this.catalog.installed.get(plugin.id);
        this.details.append(this.detailsHeader(plugin.iconUrl, plugin.displayName,
            [plugin.publisher, plugin.version, plugin.id, plugin.downloadCount !== undefined ? `${formatCount(plugin.downloadCount)} downloads` : undefined, subtitle],
            this.registryBadges(plugin)));
        const busy = this.operations.isBusy(plugin.id);
        const actions = element('div', 'forge-plugins-details-actions');
        if (!installed) {
            actions.append(actionButton('install', busy ? 'Installing…' : 'Install', { disabled: busy }));
        } else if (comparePluginVersions(plugin.version, installed.version) > 0 && !installed.builtin) {
            const update = actionButton('update', `Update to ${plugin.version}`, { disabled: busy });
            update.dataset.version = plugin.version;
            actions.append(update);
        } else {
            actions.append(actionButton('show-installed', 'Installed', { secondary: true, title: 'Show in the Installed tab' }));
        }
        this.details.append(actions);
        if (!plugin.compatible) {
            this.details.append(this.compatibilityNote(plugin.requiredApi));
        }
        if (plugin.description) {
            this.details.append(element('p', 'forge-plugins-details-description', plugin.description));
        }
        const readme = element('div', 'forge-plugins-readme');
        this.details.append(readme);
        if (plugin.readmeUrl) {
            this.renderReadme(readme, `registry:${plugin.id}@${plugin.version}`, { remote: plugin.readmeUrl }, token);
        } else {
            // Open VSX search entries carry no README link: take it from the extension's details.
            this.catalog.resolveRegistryPlugin(plugin.id).then(full => {
                if (full?.readmeUrl && token === this.detailsToken) {
                    this.renderReadme(readme, `registry:${full.id}@${full.version}`, { remote: full.readmeUrl }, token);
                }
            }, () => undefined);
        }
    }

    protected renderUnsupportedDetails(entry: UnsupportedExtension): void {
        this.details.dataset.unsupportedId = entry.ids[0];
        const card = element('div', 'forge-plugins-unsupported');
        card.append(this.detailsHeader(undefined, entry.name, [entry.ids.join(', ')], ['Not available in Forge']));
        card.append(element('p', 'forge-plugins-details-description', `${entry.name} is a proprietary Microsoft extension. ${entry.reason}`));
        card.append(element('div', 'forge-plugins-alternatives-title', entry.alternatives.length === 1 ? 'Open alternative' : 'Open alternatives'));
        for (const alternative of entry.alternatives) {
            const item = element('div', 'forge-plugins-alternative');
            if (alternative.id) {
                item.dataset.alternativeId = alternative.id;
            }
            const text = element('div', 'forge-plugins-alternative-text');
            text.append(element('div', 'forge-plugins-alternative-name', alternative.name), element('div', 'forge-plugins-alternative-description', alternative.description));
            item.append(text);
            if (alternative.id) {
                const installed = this.catalog.installed.has(alternative.id);
                const show = actionButton('show-alternative', installed ? 'Installed' : 'Show', { secondary: installed });
                show.dataset.alternativeId = alternative.id;
                item.append(show);
            } else if (alternative.url) {
                const open = actionButton('open-url', 'Open Website', { secondary: true });
                open.dataset.url = alternative.url;
                item.append(open);
            }
            card.append(item);
        }
        this.details.append(card);
    }

    protected renderReadme(target: HTMLElement, key: string, source: { local?: string; remote?: string }, token: number): void {
        target.append(element('div', 'forge-plugins-readme-loading', 'Loading README…'));
        this.catalog.readme(key, source).then(html => {
            if (token !== this.detailsToken) {
                return;
            }
            target.replaceChildren();
            if (html) {
                const body = element('div', 'forge-plugins-readme-body');
                // Sanitized by DOMPurify in PluginsCatalog.readme.
                body.innerHTML = html;
                target.append(body);
            }
        }, error => {
            if (token === this.detailsToken) {
                target.replaceChildren(element('div', 'forge-plugins-readme-loading', `README is not available: ${errorMessage(error)}`));
            }
        });
    }

    protected onDetailsClick(event: MouseEvent): void {
        const target = event.target instanceof Element ? event.target : undefined;
        const anchor = target?.closest('a[href]');
        if (anchor instanceof HTMLAnchorElement && /^https?:/.test(anchor.href)) {
            // README links open in the browser, never inside the view.
            event.preventDefault();
            this.services.windowService.openNewWindow(anchor.href, { external: true });
            return;
        }
        const action = target?.closest<HTMLElement>('[data-action]');
        if (!action || (action instanceof HTMLButtonElement && action.disabled)) {
            return;
        }
        event.preventDefault();
        this.runAction(action).catch(error => this.services.messages.error(`Plugins: ${errorMessage(error)}`));
    }

    protected async runAction(action: HTMLElement): Promise<void> {
        const row = this.selectedRow();
        const id = this.details.dataset.pluginId;
        switch (action.dataset.action) {
            case 'install': {
                const plugin = row?.kind === 'registry' ? row.plugin : row?.kind === 'recommended' ? this.recommendedInfo.get(row.id) : undefined;
                if (plugin) {
                    await this.operations.installFromRegistry(plugin);
                }
                return;
            }
            case 'update': {
                const latest = id ? await this.catalog.resolveRegistryPlugin(id) : undefined;
                const plugin = row?.kind === 'registry' ? row.plugin : latest;
                if (plugin) {
                    await this.operations.installFromRegistry(plugin);
                }
                return;
            }
            case 'uninstall': return id ? this.operations.uninstall(id) : undefined;
            case 'disable': return id ? this.operations.setEnabledGlobally(id, false) : undefined;
            case 'enable': return id ? this.operations.setEnabledGlobally(id, true) : undefined;
            case 'disable-project': return id ? this.operations.setEnabledForProject(id, false) : undefined;
            case 'enable-project': return id ? this.operations.setEnabledForProject(id, true) : undefined;
            case 'open-profiler':
                await this.services.commands.executeCommand(ForgePluginCommands.OPEN_PROFILER);
                return;
            case 'show-installed':
                this.queries.installed = id ?? '';
                this.setTab('installed');
                return;
            case 'show-alternative': {
                const alternative = action.dataset.alternativeId;
                if (alternative) {
                    const installed = this.catalog.installed.has(alternative);
                    if (installed) {
                        this.queries.installed = alternative;
                        this.setTab('installed');
                    } else {
                        this.queries.marketplace = alternative;
                        this.setTab('marketplace');
                    }
                }
                return;
            }
            case 'open-url':
                if (action.dataset.url) {
                    this.services.windowService.openNewWindow(action.dataset.url, { external: true });
                }
                return;
        }
    }
}
