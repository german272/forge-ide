import '../../../src/browser/style/xterm.css';
import { CommandContribution } from '@theia/core/lib/common/command';
import { TerminalContribution } from '@theia/terminal/lib/browser/terminal-widget-impl';
import {
    FileDiffPostLinkProvider, FileDiffPreLinkProvider, FileLinkProvider, LocalFileLinkProvider
} from '@theia/terminal/lib/browser/terminal-file-link-provider';
import { UrlLinkProvider } from '@theia/terminal/lib/browser/terminal-url-link-provider';
import type { TerminalLinkProvider } from '@theia/terminal/lib/browser/terminal-link-provider';
import type { TerminalBindings } from '../terminal-frontend-module.js';
import { XtermFeatureContribution } from './xterm-feature-contribution.js';
import {
    ForgeFileDiffPostLinkProvider, ForgeFileDiffPreLinkProvider, ForgeFileLinkProvider, ForgeUrlLinkProvider, NoLinkProvider, TerminalCwdResolver
} from './terminal-link-providers.js';

/**
 * Bindings of the in-terminal features (shell-integration marks, command navigation, copy last
 * output, find, error highlighting, links, drag and drop, WebGL fallback). Everything attaches when
 * a terminal widget is created; nothing runs at startup.
 */
export const bindTerminalXtermFeatures: TerminalBindings = (bind, _unbind, _isBound, rebind) => {
    bind(XtermFeatureContribution).toSelf().inSingletonScope();
    bind(TerminalContribution).toService(XtermFeatureContribution);
    bind(CommandContribution).toService(XtermFeatureContribution);

    // Links: Theia's contribution point stays; its path / URL providers are replaced (see terminal-link-providers.ts).
    bind(TerminalCwdResolver).toSelf().inSingletonScope();
    rebind<TerminalLinkProvider>(FileLinkProvider).to(ForgeFileLinkProvider).inSingletonScope();
    rebind<TerminalLinkProvider>(LocalFileLinkProvider).to(NoLinkProvider).inSingletonScope();
    rebind<TerminalLinkProvider>(UrlLinkProvider).to(ForgeUrlLinkProvider).inSingletonScope();
    rebind<TerminalLinkProvider>(FileDiffPreLinkProvider).to(ForgeFileDiffPreLinkProvider).inSingletonScope();
    rebind<TerminalLinkProvider>(FileDiffPostLinkProvider).to(ForgeFileDiffPostLinkProvider).inSingletonScope();
};
