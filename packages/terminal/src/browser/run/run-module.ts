import '../../../src/browser/style/dependencies.css';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { CommandContribution } from '@theia/core/lib/common/command';
import { RunConfigurationProvider } from '@forge/layout/lib/browser/run-configurations';
import type { TerminalBindings } from '../terminal-frontend-module.js';
import { DependencyStatusContribution } from './dependency-status.js';
import { ScriptRunConfigurations } from './script-run-configurations.js';

/**
 * Project scripts in the title bar's run group (instead of buttons in the terminal panel), and the
 * «Dependencies not installed · Install» status bar entry.
 */
export const bindRunConfigurations: TerminalBindings = bind => {
    bind(ScriptRunConfigurations).toSelf().inSingletonScope();
    bind(RunConfigurationProvider).toService(ScriptRunConfigurations);

    bind(DependencyStatusContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(DependencyStatusContribution);
    bind(CommandContribution).toService(DependencyStatusContribution);
};
