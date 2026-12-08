import '../../../src/browser/style/strip.css';
import { CommandContribution } from '@theia/core/lib/common/command';
import { MenuContribution } from '@theia/core/lib/common/menu';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import type { TerminalBindings } from '../terminal-frontend-module.js';
import { TerminalStripActions } from './strip-actions.js';
import { TerminalStripContribution } from './strip-contribution.js';
import { TerminalStripWidget } from './terminal-strip.js';

/** Bindings of the 'strip' piece: the terminal strip left of the status bar. */
export const bindTerminalStrip: TerminalBindings = (bind, _unbind, _isBound, _rebind) => {
    bind(TerminalStripActions).toSelf().inSingletonScope();
    bind(TerminalStripWidget).toSelf().inSingletonScope();
    bind(TerminalStripContribution).toSelf().inSingletonScope();
    for (const identifier of [FrontendApplicationContribution, CommandContribution, MenuContribution]) {
        bind(identifier).toService(TerminalStripContribution);
    }
};
