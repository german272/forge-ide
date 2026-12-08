import { inject, injectable } from '@theia/core/shared/inversify';
import { KeybindingRegistry } from '@theia/core/lib/browser/keybinding';

/** Hotkeys for tooltips, read from the keybinding registry (keys are bound by @forge/keymap). */
@injectable()
export class HotkeyLabels {

    @inject(KeybindingRegistry) protected readonly keybindings!: KeybindingRegistry;

    /** Display form of the first keybinding of a command, e.g. `⌥1` / `Alt+1`; `argsFilter` picks bindings by their args. */
    forCommand(commandId: string, argsFilter?: (args: unknown) => boolean): string | undefined {
        const binding = this.keybindings.getKeybindingsForCommand(commandId)
            .find(candidate => !argsFilter || argsFilter(candidate.args));
        if (!binding) {
            return undefined;
        }
        const accelerator = this.keybindings.acceleratorFor(binding, '+');
        return accelerator.length > 0 ? accelerator.join(' ') : undefined;
    }

    /** `Label (Hotkey)`, or just the label. */
    tooltip(label: string, commandId: string | undefined, argsFilter?: (args: unknown) => boolean, fallbackHotkey?: string): string {
        const hotkey = (commandId ? this.forCommand(commandId, argsFilter) : undefined) ?? fallbackHotkey;
        return hotkey ? `${label} (${hotkey})` : label;
    }
}
