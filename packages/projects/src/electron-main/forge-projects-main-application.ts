import { inject, injectable } from '@theia/core/shared/inversify';
import { BrowserWindow } from '@theia/core/electron-shared/electron';
import type { WebContents } from '@theia/core/electron-shared/electron';
import { promises as fs } from 'fs';
import * as path from 'path';
import { ElectronMainCommandOptions } from '@theia/core/lib/electron-main/electron-main-application';
import { TheiaRendererAPI } from '@theia/core/lib/electron-main/electron-api-main';
import { LaunchArguments } from '@theia/core/lib/common/launch-arguments';
import { WindowSearchParams } from '@theia/core/lib/common/window';
import { ForgeElectronMainApplication } from '@forge/layout/lib/electron-main/forge-electron-main-application';
import { PROJECT_ID_QUERY } from '../common/projects-protocol.js';
import { ProjectManager } from './project-manager.js';
import { ProjectWindowManager } from './project-window-manager.js';

/**
 * One window, one tab per project (docs/stage4-design.md): the window is only a host for the
 * project views. Start restores ~/.forge/session.json, `forge <path>` from a second instance opens
 * a tab, and Theia's "open a window" paths open a tab or focus the window instead.
 */
@injectable()
export class ForgeProjectsMainApplication extends ForgeElectronMainApplication {

    @inject(ProjectManager)
    protected readonly projects!: ProjectManager;

    @inject(ProjectWindowManager)
    protected readonly projectWindows!: ProjectWindowManager;

    protected startingProjects: Promise<void> | undefined;
    /** `file://…/index.html` of the frontend, to recognise frontend URLs. */
    protected frontendHtmlUrl: string | undefined;

    protected override async handleMainCommand(options: ElectronMainCommandOptions): Promise<void> {
        if (this.projects.isStarted || this.startingProjects) {
            await this.startingProjects;
            await this.projects.openFromCli(options.file, options.cwd);
            return;
        }
        this.startingProjects = this.startProjects(options);
        await this.startingProjects;
    }

    protected async startProjects(options: ElectronMainCommandOptions): Promise<void> {
        let file: string | undefined;
        if (options.file) {
            try {
                file = await fs.realpath(path.resolve(options.cwd, options.file));
            } catch {
                console.error(`Could not resolve the workspace path. "${options.file}" is not a valid 'file' option.`);
            }
        }
        const windowOptions = await this.getLastWindowOptions();
        const [baseUri, host] = await Promise.all([this.createWindowUri(), this.reuseOrCreateWindow(windowOptions)]);
        this.frontendHtmlUrl = baseUri.withQuery('').withFragment('').toString(true);
        await this.projects.start(host, {
            webPreferences: windowOptions.webPreferences ?? {},
            viewUrl: (projectId, root) => baseUri
                .withQuery(`${baseUri.query}&${PROJECT_ID_QUERY}=${encodeURIComponent(projectId)}`)
                .withFragment(root ? encodeURI(root) : '!empty')
                .toString(true)
        }, file);
    }

    isFrontendUrl(url: string): boolean {
        return this.frontendHtmlUrl !== undefined && url.split(/[?#]/)[0] === this.frontendHtmlUrl;
    }

    /** "New Window": there is only one window; bring it forward. */
    override async openDefaultWindow(params?: WindowSearchParams, launchArgs?: LaunchArguments): Promise<BrowserWindow> {
        const host = this.projectWindows.hostWindow;
        if (!this.projects.isStarted || !host) {
            return super.openDefaultWindow(params, launchArgs);
        }
        this.projectWindows.focusHost();
        return host;
    }

    protected override async openWindowWithWorkspace(workspacePath: string, launchArgs?: LaunchArguments): Promise<BrowserWindow> {
        const host = this.projectWindows.hostWindow;
        if (!this.projects.isStarted || !host) {
            return super.openWindowWithWorkspace(workspacePath, launchArgs);
        }
        if (workspacePath) {
            await this.projects.open(workspacePath);
        }
        this.projectWindows.focusHost();
        return host;
    }

    /** A project view asks about the title bar style of "its" window: answer for the host window. */
    override getTitleBarStyleAtStartup(webContents: WebContents): 'native' | 'custom' {
        return super.getTitleBarStyleAtStartup(this.hostContents(webContents));
    }

    override closeWindowById(webContentsId: number): void {
        const view = this.projectWindows.liveViews.find(candidate => candidate.webContents.id === webContentsId);
        if (view) {
            this.projects.close(view.projectId).catch(error => console.error('Forge: closing a project failed', error));
            return;
        }
        const host = this.projectWindows.hostWindow;
        if (host && host.webContents.id === webContentsId) {
            // Never through TheiaElectronWindow.close(): it waits for the empty host page to confirm.
            host.close();
            return;
        }
        super.closeWindowById(webContentsId);
    }

    override async restart(webContents: WebContents): Promise<void> {
        if (this.projectWindows.isProjectView(webContents)) {
            await this.projects.restartViews();
            return;
        }
        return super.restart(webContents);
    }

    override async openUrl(url: string): Promise<void> {
        const active = this.projects.activeWebContents();
        if (active) {
            await TheiaRendererAPI.openUrl(active, url);
            return;
        }
        return super.openUrl(url);
    }

    protected hostContents(webContents: WebContents): WebContents {
        if (this.projectWindows.isProjectView(webContents)) {
            const host = BrowserWindow.fromWebContents(webContents) ?? this.projectWindows.hostWindow;
            if (host) {
                return host.webContents;
            }
        }
        return webContents;
    }
}
