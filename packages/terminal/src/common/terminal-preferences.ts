import { interfaces } from '@theia/core/shared/inversify';
import { PreferenceContribution, PreferenceSchema } from '@theia/core/lib/common/preferences/preference-schema';

/** Forge terminal preferences (spec "Терминалы"). Bound in the frontend and the backend. */
export namespace TerminalPreferenceNames {
    /** 'strip': a button per terminal left of the status bar; 'compact': one `>_ N` button. */
    export const STRIP_MODE = 'forge.terminal.strip';
    /** OS notification when a command that ran longer than 10 s finishes while the panel is hidden. */
    export const NOTIFY_LONG_COMMANDS = 'forge.terminal.notifyLongCommands';
    /** Hide the panel when focus moves to the editor; it comes back from the strip. */
    export const AUTO_HIDE = 'forge.terminal.autoHide';
}

export const LONG_COMMAND_MS = 10_000;

export const terminalPreferenceSchema: PreferenceSchema = {
    properties: {
        [TerminalPreferenceNames.STRIP_MODE]: {
            type: 'string',
            enum: ['strip', 'compact'],
            default: 'strip',
            description: 'Terminal strip left of the status bar: a button per terminal, or one compact >_ button with the number of terminals.'
        },
        [TerminalPreferenceNames.NOTIFY_LONG_COMMANDS]: {
            type: 'boolean',
            default: true,
            description: 'Show an OS notification when a terminal command that ran longer than 10 seconds finishes while the terminal panel is hidden.'
        },
        [TerminalPreferenceNames.AUTO_HIDE]: {
            type: 'boolean',
            default: false,
            description: 'Hide the terminal panel when focus moves to the editor.'
        }
    }
};

export function bindTerminalPreferences(bind: interfaces.Bind): void {
    bind(PreferenceContribution).toConstantValue({ schema: terminalPreferenceSchema });
}
