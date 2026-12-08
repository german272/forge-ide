import { injectable } from '@theia/core/shared/inversify';
import { WebContentsView, app } from '@theia/core/electron-shared/electron';
import type { BrowserWindow, WebContents, WebPreferences } from '@theia/core/electron-shared/electron';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { FrontendApplicationState, StopReason } from '@theia/core/lib/common/frontend-application-state';
import { TheiaRendererAPI } from '@theia/core/lib/electron-main/electron-api-main';
import * as fs from 'fs';
import { isSameDocumentUrl } from '../common/frontend-url.js';
import * as path from 'path';

/** How long main waits for a view's frontend to flush its state / acknowledge "about to close". */
export const VIEW_FLUSH_TIMEOUT_MS = 2000;

export interface ProjectView {
    readonly projectId: string;
    readonly view: WebContentsView;
    readonly webContents: WebContents;
    /** Theia frontend application state reported by the view. */
    appState: FrontendApplicationState;
    /** The page finished loading at least once (Theia's preload handlers exist). */
    loaded: boolean;
    /** Being destroyed: hidden, waiting for flush / about-to-close. */
    closing: boolean;
    readonly toDispose: DisposableCollection;
}

export interface DestroyViewOptions {
    /** Asks the frontend to store its state (ProjectsClient.flushState); bounded by VIEW_FLUSH_TIMEOUT_MS. */
    readonly flush?: () => Promise<void>;
    /** The renderer is gone: just drop the view. */
    readonly dead?: boolean;
}

/**
 * The single host window and one WebContentsView per project that has a view (active or warm).
 * All views run in one renderer process (`--process-per-site`, see docs/stage4-design.md).
 * Pure mechanics: which view to create/show/hide/destroy is decided by ProjectRegistry.
 */
@injectable()
export class ProjectWindowManager {

    protected host: BrowserWindow | undefined;
    protected webPreferences: WebPreferences = {};
    protected readonly views = new Map<string, ProjectView>();
    protected readonly pendingDestroys = new Map<string, Promise<void>>();
    protected activeId: string | undefined;
    protected readonly hostDisposables = new DisposableCollection();
    protected closeHandler: ((event: Electron.Event) => void) | undefined;

    protected readonly onDidChangeActiveViewEmitter = new Emitter<WebContents | undefined>();
    /** The active view changed (or was recreated): the application menu must follow it. */
    readonly onDidChangeActiveView: Event<WebContents | undefined> = this.onDidChangeActiveViewEmitter.event;

    protected readonly onDidRenderProcessGoneEmitter = new Emitter<string>();
    /** A view's renderer died (all views share one process); fires once per view, with its project id. */
    readonly onDidRenderProcessGone: Event<string> = this.onDidRenderProcessGoneEmitter.event;

    protected readonly onDidLoadViewEmitter = new Emitter<string>();
    readonly onDidLoadView: Event<string> = this.onDidLoadViewEmitter.event;

    get hostWindow(): BrowserWindow | undefined {
        return this.host && !this.host.isDestroyed() ? this.host : undefined;
    }

    get activeProjectId(): string | undefined {
        return this.activeId;
    }

    attachHost(host: BrowserWindow, webPreferences: WebPreferences): void {
        this.host = host;
        this.webPreferences = webPreferences;
        const layout = () => this.layoutViews();
        for (const event of ['resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'restore'] as const) {
            this.listen(host, event, layout);
        }
        this.listen(host, 'focus', () => {
            this.focusActiveView();
            this.forEachView(view => TheiaRendererAPI.sendWindowEvent(view.webContents, 'focus'));
        });
        this.listen(host, 'maximize', () => this.forEachView(view => TheiaRendererAPI.sendWindowEvent(view.webContents, 'maximize')));
        this.listen(host, 'unmaximize', () => this.forEachView(view => TheiaRendererAPI.sendWindowEvent(view.webContents, 'unmaximize')));
        this.listen(host, 'close', event => this.closeHandler?.(event));
        // The window title is the active project's name, not the host page's title.
        this.listen(host, 'page-title-updated', event => event.preventDefault());
        this.loadHostPage(host);
        host.once('closed', () => {
            this.hostDisposables.dispose();
            for (const view of [...this.views.values()]) {
                this.disposeView(view);
            }
            this.host = undefined;
            this.activeId = undefined;
        });
    }

    /**
     * A tiny same-origin `file://` page with the window background. An unloaded BrowserWindow has no
     * renderer process, but its never-initialised page target blocks CDP clients (Playwright waits for
     * every page); a `file://` page joins the views' renderer (`--process-per-site`), so it costs no process.
     */
    protected loadHostPage(host: BrowserWindow): void {
        const background = /^#[0-9a-fA-F]{3,8}$/.test(host.getBackgroundColor()) ? host.getBackgroundColor() : '#000000';
        const html = '<!DOCTYPE html><html><head><meta charset="utf-8"><title></title>'
            + `<style>html,body{margin:0;height:100%;background:${background}}</style></head><body></body></html>\n`;
        const file = path.join(app.getPath('userData'), 'forge-host.html');
        try {
            if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== html) {
                fs.mkdirSync(path.dirname(file), { recursive: true });
                fs.writeFileSync(file, html);
            }
            host.loadFile(file).catch(error => console.warn('Forge: cannot load the host page', error));
        } catch (error) {
            console.warn('Forge: cannot write the host page', error);
        }
    }

    /** Called on the host window's 'close' event (before Theia's handlers decide anything). */
    setCloseHandler(handler: (event: Electron.Event) => void): void {
        this.closeHandler = handler;
    }

    getView(projectId: string): ProjectView | undefined {
        const view = this.views.get(projectId);
        return view && !view.webContents.isDestroyed() ? view : undefined;
    }

    get liveViews(): ProjectView[] {
        return [...this.views.values()].filter(view => !view.closing && !view.webContents.isDestroyed());
    }

    projectOf(webContents: WebContents): string | undefined {
        for (const view of this.views.values()) {
            if (view.webContents.id === webContents.id) {
                return view.projectId;
            }
        }
        return undefined;
    }

    isProjectView(webContents: WebContents): boolean {
        return this.projectOf(webContents) !== undefined;
    }

    activeWebContents(): WebContents | undefined {
        return this.activeId === undefined ? undefined : this.getView(this.activeId)?.webContents;
    }

    /** Resolves when an earlier destroy of this project's view finished (state flushed). */
    whenDestroyed(projectId: string): Promise<void> {
        return this.pendingDestroys.get(projectId) ?? Promise.resolve();
    }

    /** Creates a hidden view for the project and starts loading the frontend. */
    createView(projectId: string, url: string): ProjectView {
        const host = this.hostWindow;
        if (!host) {
            throw new Error('Forge: no host window');
        }
        const existing = this.getView(projectId);
        if (existing && !existing.closing) {
            return existing;
        }
        const view = new WebContentsView({ webPreferences: { ...this.webPreferences, backgroundThrottling: true } });
        const webContents = view.webContents;
        const projectView: ProjectView = {
            projectId, view, webContents, appState: 'init', loaded: false, closing: false, toDispose: new DisposableCollection()
        };
        view.setVisible(false);
        view.setBackgroundColor(host.getBackgroundColor());
        this.setBounds(view);
        host.contentView.addChildView(view);
        this.views.set(projectId, projectView);
        this.wireView(projectView);
        webContents.loadURL(url).catch(error => console.error(`Forge: cannot load the view of project ${projectId}`, error));
        return projectView;
    }

    /** Navigates an existing view to a new frontend URL (a welcome tab that got a folder). */
    navigateView(projectId: string, url: string): void {
        const view = this.getView(projectId);
        if (!view) {
            return;
        }
        view.appState = 'init';
        const { webContents } = view;
        if (isSameDocumentUrl(webContents.getURL(), url)) {
            // `…#!empty` → `…#/path` differs only by the fragment: Chromium just changes the hash and keeps the
            // page, so Theia would stay without a workspace. Reload once the hash is in place.
            const onInPage = (_event: Electron.Event, _url: string, isMainFrame: boolean): void => {
                if (isMainFrame) {
                    stop();
                    webContents.reload();
                }
            };
            const stop = (): void => {
                webContents.removeListener('did-navigate-in-page', onInPage);
                webContents.removeListener('did-start-navigation', onFullNavigation);
            };
            // Chromium did a full navigation after all: nothing to add.
            const onFullNavigation = (details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>): void => {
                if (details.isMainFrame && !details.isSameDocument) {
                    stop();
                }
            };
            webContents.on('did-navigate-in-page', onInPage);
            webContents.on('did-start-navigation', onFullNavigation);
        }
        webContents.loadURL(url).catch(error => console.error(`Forge: cannot load the view of project ${projectId}`, error));
    }

    showView(projectId: string): void {
        const host = this.hostWindow;
        const view = this.getView(projectId);
        if (!host || !view) {
            return;
        }
        const changed = this.activeId !== projectId;
        this.activeId = projectId;
        // Re-adding moves the view on top of its siblings.
        host.contentView.addChildView(view.view);
        view.view.setVisible(true);
        view.webContents.setBackgroundThrottling(false);
        this.focusActiveView();
        if (view.loaded) {
            this.showHost();
        }
        if (changed) {
            this.onDidChangeActiveViewEmitter.fire(view.webContents);
        }
    }

    hideView(projectId: string): void {
        const view = this.getView(projectId);
        if (!view) {
            return;
        }
        view.view.setVisible(false);
        view.webContents.setBackgroundThrottling(true);
        if (this.activeId === projectId) {
            this.activeId = undefined;
        }
    }

    /**
     * Hibernation / close: hide now, let the frontend flush its state, tell it the window is about to
     * close (the backend then closes its connection: plugin host and watchers stop), drop the view.
     */
    destroyView(projectId: string, options: DestroyViewOptions = {}): Promise<void> {
        const view = this.views.get(projectId);
        if (!view || view.closing) {
            return this.whenDestroyed(projectId);
        }
        view.closing = true;
        if (this.activeId === projectId) {
            this.activeId = undefined;
        }
        if (!view.webContents.isDestroyed()) {
            view.view.setVisible(false);
        }
        const done = (async () => {
            if (!options.dead && !view.webContents.isDestroyed()) {
                if (options.flush) {
                    await withTimeout(options.flush().catch(error => console.warn(`Forge: flushState of ${projectId} failed`, error)), VIEW_FLUSH_TIMEOUT_MS);
                }
                if (view.loaded && !view.webContents.isDestroyed()) {
                    await withTimeout(TheiaRendererAPI.sendAboutToClose(view.webContents), VIEW_FLUSH_TIMEOUT_MS);
                }
            }
            this.disposeView(view);
        })().finally(() => {
            if (this.pendingDestroys.get(projectId) === done) {
                this.pendingDestroys.delete(projectId);
            }
        });
        this.pendingDestroys.set(projectId, done);
        return done;
    }

    /**
     * Asks the view's frontend whether it may stop (unsaved editors dialog). A frontend that is not
     * ready has nothing to confirm. A hidden view that takes long (a dialog) is revealed via `reveal`.
     */
    async requestClose(projectId: string, reason: StopReason, reveal?: () => void): Promise<boolean> {
        const view = this.getView(projectId);
        if (!view || view.closing || view.appState !== 'ready') {
            return true;
        }
        const answer = TheiaRendererAPI.requestClose(view.webContents, reason);
        if (reveal && this.activeId !== projectId) {
            const timer = setTimeout(reveal, 300);
            answer.finally(() => clearTimeout(timer)).catch(() => undefined);
        }
        return answer;
    }

    /** Waits for the frontend to acknowledge "about to close" (window close / quit), bounded. */
    async sendAboutToClose(projectId: string): Promise<void> {
        const view = this.getView(projectId);
        if (view && view.loaded) {
            await withTimeout(TheiaRendererAPI.sendAboutToClose(view.webContents), VIEW_FLUSH_TIMEOUT_MS);
        }
    }

    setTitle(title: string): void {
        this.hostWindow?.setTitle(title);
    }

    showHost(): void {
        const host = this.hostWindow;
        if (host && !host.isVisible()) {
            host.show();
        }
    }

    /** Brings the window forward (second instance, `forge <path>`). */
    focusHost(): void {
        const host = this.hostWindow;
        if (!host) {
            return;
        }
        if (host.isMinimized()) {
            host.restore();
        }
        this.showHost();
        host.focus();
    }

    protected focusActiveView(): void {
        // WebContents.focus() also focuses the owner window on macOS: only move focus inside a focused
        // window (the host 'focus' event comes back here), so a background switch never steals focus.
        const host = this.hostWindow;
        const webContents = this.activeWebContents();
        if (host && webContents && host.isFocused()) {
            webContents.focus();
        }
    }

    protected wireView(projectView: ProjectView): void {
        const { webContents, toDispose, projectId } = projectView;
        const reload = (newUrl?: string) => this.reloadView(projectView, newUrl);
        toDispose.push(TheiaRendererAPI.onRequestReload(webContents, reload));
        toDispose.push(TheiaRendererAPI.onApplicationStateChanged(webContents, state => {
            projectView.appState = state;
        }));
        webContents.removeAllListeners('devtools-reload-page');
        webContents.on('devtools-reload-page', () => reload());
        webContents.on('did-finish-load', () => {
            projectView.loaded = true;
            if (this.activeId === projectId) {
                this.showHost();
            }
            this.onDidLoadViewEmitter.fire(projectId);
        });
        webContents.on('render-process-gone', (_event, details) => {
            if (details.reason !== 'clean-exit' && !projectView.closing) {
                this.onDidRenderProcessGoneEmitter.fire(projectId);
            }
        });
        webContents.once('destroyed', () => {
            toDispose.dispose();
            if (this.views.get(projectId) === projectView) {
                this.views.delete(projectId);
            }
        });
    }

    protected reloadView(projectView: ProjectView, newUrl?: string): void {
        const { webContents } = projectView;
        const doReload = () => {
            if (webContents.isDestroyed()) {
                return;
            }
            projectView.appState = 'init';
            if (newUrl) {
                webContents.loadURL(newUrl).catch(error => console.error('Forge: reload failed', error));
            } else {
                webContents.reload();
            }
        };
        if (projectView.appState !== 'ready') {
            doReload();
            return;
        }
        TheiaRendererAPI.requestClose(webContents, StopReason.Reload).then(ok => ok && doReload(), () => undefined);
    }

    protected disposeView(view: ProjectView): void {
        view.toDispose.dispose();
        if (this.views.get(view.projectId) === view) {
            this.views.delete(view.projectId);
        }
        if (this.activeId === view.projectId) {
            this.activeId = undefined;
        }
        const host = this.hostWindow;
        if (host) {
            try {
                host.contentView.removeChildView(view.view);
            } catch {
                // Already detached.
            }
        }
        if (!view.webContents.isDestroyed()) {
            view.webContents.close();
        }
    }

    protected layoutViews(): void {
        for (const view of this.views.values()) {
            this.setBounds(view.view);
        }
    }

    protected setBounds(view: WebContentsView): void {
        const host = this.hostWindow;
        if (host) {
            const [width, height] = host.getContentSize();
            view.setBounds({ x: 0, y: 0, width, height });
        }
    }

    protected forEachView(action: (view: ProjectView) => void): void {
        for (const view of this.views.values()) {
            if (!view.webContents.isDestroyed()) {
                action(view);
            }
        }
    }

    protected listen(host: BrowserWindow, event: string, listener: (event: Electron.Event) => void): void {
        // BrowserWindow's typed overloads do not accept a computed event name.
        const emitter = host as unknown as NodeJS.EventEmitter;
        emitter.on(event, listener);
        this.hostDisposables.push(Disposable.create(() => emitter.removeListener(event, listener)));
    }
}

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
    return new Promise<T | undefined>(resolve => {
        const timer = setTimeout(() => resolve(undefined), ms);
        promise.then(value => {
            clearTimeout(timer);
            resolve(value);
        }, () => {
            clearTimeout(timer);
            resolve(undefined);
        });
    });
}
