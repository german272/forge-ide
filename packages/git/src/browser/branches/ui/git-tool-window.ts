import '../../../../src/browser/branches/style/git-tool-window.css';
import { BaseWidget, Message, Widget } from '@theia/core/lib/browser/widgets/widget';
import { Disposable } from '@theia/core/lib/common/disposable';
import { GIT_TOOL_WINDOW_WIDGET_ID, GitToolWindowApi, GitToolWindowTab, GitToolWindowTabView } from '../branches-api.js';
import { element } from './dom.js';

/**
 * The Git tool window (bottom, Alt+9): a tab strip over contributed tabs (GitToolWindowTab). Stage 5 has
 * «Console»; stage 6 adds «Log». A tab's content is created when it is first selected.
 */
export class GitToolWindow extends BaseWidget implements GitToolWindowApi {

    protected readonly tabStrip = element('div', 'forge-git-tabs');
    protected readonly body = element('div', 'forge-git-tab-body');
    protected readonly views = new Map<string, Promise<GitToolWindowTabView>>();
    protected readonly loadedViews = new Map<string, GitToolWindowTabView>();
    protected activeId: string | undefined;

    constructor(protected readonly tabs: readonly GitToolWindowTab[]) {
        super();
        this.id = GIT_TOOL_WINDOW_WIDGET_ID;
        this.title.label = 'Git';
        this.title.caption = 'Git';
        this.title.iconClass = 'forge-icon forge-icon-git-log';
        this.title.closable = true;
        this.addClass('forge-git-tool-window');
        this.node.tabIndex = -1;
        this.tabStrip.setAttribute('role', 'tablist');
        this.tabStrip.setAttribute('aria-label', 'Git');
        for (const tab of tabs) {
            const button = element('button', 'forge-git-tab', tab.label);
            button.type = 'button';
            button.setAttribute('role', 'tab');
            button.dataset.tab = tab.id;
            button.addEventListener('click', () => {
                this.selectTab(tab.id).catch(error => console.error(`Forge: could not open the Git '${tab.label}' tab`, error));
            });
            this.tabStrip.append(button);
        }
        this.node.append(this.tabStrip, this.body);
        this.toDispose.push(Disposable.create(() => {
            for (const view of this.loadedViews.values()) {
                view.dispose();
            }
        }));
        const first = tabs[0];
        if (first) {
            this.selectTab(first.id).catch(error => console.error('Forge: could not open the Git tool window tab', error));
        }
    }

    async selectTab(id: string): Promise<void> {
        const tab = this.tabs.find(candidate => candidate.id === id);
        if (!tab) {
            return;
        }
        this.activeId = id;
        for (const button of Array.from(this.tabStrip.querySelectorAll<HTMLElement>('.forge-git-tab'))) {
            const active = button.dataset.tab === id;
            button.classList.toggle('forge-git-tab-active', active);
            button.setAttribute('aria-selected', String(active));
        }
        const view = await this.viewOf(tab);
        if (this.activeId !== id || this.isDisposed) {
            return;
        }
        for (const [viewId, loaded] of this.loadedViews) {
            loaded.node.hidden = viewId !== id;
        }
        view.onShow?.();
    }

    protected viewOf(tab: GitToolWindowTab): Promise<GitToolWindowTabView> {
        let view = this.views.get(tab.id);
        if (!view) {
            view = tab.create().then(created => {
                created.node.classList.add('forge-git-tab-content');
                created.node.hidden = true;
                this.body.append(created.node);
                this.loadedViews.set(tab.id, created);
                return created;
            });
            view.catch(() => this.views.delete(tab.id));
            this.views.set(tab.id, view);
        }
        return view;
    }

    protected get activeView(): GitToolWindowTabView | undefined {
        return this.activeId === undefined ? undefined : this.loadedViews.get(this.activeId);
    }

    protected override onAfterShow(msg: Message): void {
        super.onAfterShow(msg);
        this.activeView?.onShow?.();
    }

    protected override onResize(msg: Widget.ResizeMessage): void {
        super.onResize(msg);
        this.activeView?.onResize?.();
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        const view = this.activeView;
        if (view?.focus) {
            view.focus();
        } else {
            this.node.focus();
        }
    }
}

export function createGitToolWindow(tabs: readonly GitToolWindowTab[]): GitToolWindow {
    return new GitToolWindow(tabs);
}
