import { ContainerModule, interfaces } from '@theia/core/shared/inversify';
import { bindTerminalPreferences } from '../common/terminal-preferences.js';
import { bindTerminalService } from './service/service-module.js';
import { bindTerminalStrip } from './strip/strip-module.js';
import { bindTerminalPanel } from './panel/panel-module.js';
import { bindTerminalXtermFeatures } from './xterm/xterm-module.js';
import { bindRunConfigurations } from './run/run-module.js';

/** Signature of the per-piece binding functions (each piece owns its own sub-module file). */
export type TerminalBindings = (bind: interfaces.Bind, unbind: interfaces.Unbind, isBound: interfaces.IsBound, rebind: interfaces.Rebind) => void;

export default new ContainerModule((bind, unbind, isBound, rebind) => {
    bindTerminalPreferences(bind);
    bindTerminalService(bind, unbind, isBound, rebind);
    bindTerminalStrip(bind, unbind, isBound, rebind);
    bindTerminalPanel(bind, unbind, isBound, rebind);
    bindTerminalXtermFeatures(bind, unbind, isBound, rebind);
    bindRunConfigurations(bind, unbind, isBound, rebind);
});
