import { inject, injectable } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { CommandRegistry } from '@theia/core/lib/common/command';

/**
 * Test hook of the project view (e2e and the plugin smoke test drive Electron through Playwright and cannot pass
 * arguments through the palette): `window.__forgePluginsTest.executeCommand(id, ...args)` runs a command with
 * arguments and returns its result, e.g. `executeCommand('forge.plugins.installVsix', '/abs/path.vsix')`.
 */
export interface ForgePluginsTestHook {
    executeCommand(id: string, ...args: unknown[]): Promise<unknown>;
}

type HookWindow = Window & { __forgePluginsTest?: ForgePluginsTestHook };

@injectable()
export class PluginsTestHookContribution implements FrontendApplicationContribution {

    @inject(CommandRegistry) protected readonly commands!: CommandRegistry;

    onStart(): void {
        (window as HookWindow).__forgePluginsTest = {
            executeCommand: (id, ...args) => this.commands.executeCommand(id, ...args)
        };
    }
}
