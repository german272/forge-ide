import { inject, injectable } from '@theia/core/shared/inversify';
import { ElectronMainWindowServiceImpl } from '@theia/core/lib/electron-main/electron-main-window-service-impl';
import { ProjectManager } from './project-manager.js';
import { ForgeProjectsMainApplication } from './forge-projects-main-application.js';

/**
 * `WindowService.openNewWindow(url)` of a frontend URL with a `#<path>` hash (Theia's "open the
 * workspace in a new window") opens the path as a project tab instead of a second window.
 */
@injectable()
export class ForgeMainWindowService extends ElectronMainWindowServiceImpl {

    @inject(ProjectManager)
    protected readonly projects!: ProjectManager;

    @inject(ForgeProjectsMainApplication)
    protected readonly forgeApp!: ForgeProjectsMainApplication;

    override openNewWindow(url: string, options: { external: boolean }): undefined {
        if (!options.external && this.projects.isStarted && this.forgeApp.isFrontendUrl(url)) {
            const hash = url.includes('#') ? url.slice(url.indexOf('#') + 1) : '';
            const workspacePath = safeDecode(hash);
            if (workspacePath && workspacePath.startsWith('/')) {
                this.projects.open(workspacePath).catch(error => console.error('Forge: cannot open a project', error));
            }
            return undefined;
        }
        return super.openNewWindow(url, options);
    }
}

function safeDecode(value: string): string {
    try {
        return decodeURI(value);
    } catch {
        return value;
    }
}
