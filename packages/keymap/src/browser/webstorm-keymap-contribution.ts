import { inject, injectable } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser';
import { ContextKeyService } from '@theia/core/lib/browser/context-key-service';
import { Command, CommandContribution, CommandRegistry, Disposable, DisposableCollection, isOSX } from '@theia/core/lib/common';
import { PreferenceService } from '@theia/core/lib/common/preferences';
import { DoubleShiftDetector } from '../common/double-shift-detector.js';
import { KeymapEntry, KeymapId, KeymapPlatform, triggerOf } from '../common/keymap-model.js';
import { buildClaims, planKeybindings, planSignature, resolveEntryCommand, shouldShadow, swallowedKeybindings } from '../common/keymap-plan.js';
import { DEFAULT_KEYMAP, KEYMAP_PREFERENCE, toKeymapId } from '../common/keymap-preferences.js';
import { WEBSTORM_KEYMAP } from '../common/webstorm-keymap.js';
import { ForgeKeybindingRegistry } from './forge-keybinding-registry.js';

/** Theia dialogs handle Escape themselves; never steal focus from a modal. */
const DIALOG_SELECTOR = '.dialogOverlay';

/** No-op that consumes a WebStorm chord whose command is currently disabled. No label: hidden from Find Action. */
export const SwallowKeyCommand: Command = { id: 'forge.keymap.swallowKey' };

/**
 * Applies the WebStorm keymap on top of Theia's defaults (preference `forge.keymap`):
 * registers the table's chords whose commands exist, shadows the default bindings they replace,
 * and handles the two triggers Theia keybindings cannot express (double Shift, unhandled Escape).
 * Switching the preference applies or removes everything without a restart.
 */
@injectable()
export class WebStormKeymapContribution implements FrontendApplicationContribution, CommandContribution {

    @inject(ForgeKeybindingRegistry) protected readonly keybindings!: ForgeKeybindingRegistry;
    @inject(CommandRegistry) protected readonly commands!: CommandRegistry;
    @inject(PreferenceService) protected readonly preferences!: PreferenceService;
    @inject(ContextKeyService) protected readonly contextKeys!: ContextKeyService;

    protected readonly entries: readonly KeymapEntry[] = WEBSTORM_KEYMAP;
    protected readonly platform: KeymapPlatform = isOSX ? 'mac' : 'default';
    protected readonly detector = new DoubleShiftDetector();
    protected readonly applied = new DisposableCollection();
    protected readonly listeners = new DisposableCollection();
    protected appliedSignature: string | undefined;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(SwallowKeyCommand, { execute: () => undefined });
    }

    /** Runs after KeybindingRegistry.onStart, i.e. after every KeybindingContribution registered its defaults. */
    onStart(): void {
        this.sync();
        this.preferences.onPreferenceChanged(change => {
            if (change.preferenceName === KEYMAP_PREFERENCE) {
                this.sync();
            }
        });
        this.preferences.ready.then(() => this.sync());
        // Commands of lazily loaded modules and plugins appear later: bind them once they exist.
        this.commands.onCommandsChanged(() => this.sync());
        this.installListeners();
    }

    onStop(): void {
        this.listeners.dispose();
    }

    get activeKeymap(): KeymapId {
        return toKeymapId(this.preferences.get(KEYMAP_PREFERENCE, DEFAULT_KEYMAP));
    }

    protected hasCommand = (id: string): boolean => this.commands.getCommand(id) !== undefined;

    /** Brings the registry in line with the preference and the currently registered commands. */
    protected sync(): void {
        const planned = this.activeKeymap === 'webstorm' ? planKeybindings(this.entries, this.platform, this.hasCommand) : undefined;
        const signature = planned && planSignature(planned);
        if (signature === this.appliedSignature) {
            return;
        }
        this.unapply();
        if (planned && signature !== undefined) {
            const claims = buildClaims(planned, keybinding => this.keybindings.chordOf(keybinding));
            this.keybindings.shadowDefaults(binding =>
                shouldShadow({ command: binding.command, when: binding.when, chord: this.keybindings.resolvedChord(binding) }, claims));
            // Registered first, so every real binding on the same chord takes precedence.
            for (const keybinding of swallowedKeybindings(planned)) {
                this.applied.push(this.keybindings.registerForgeKeybinding({ command: SwallowKeyCommand.id, keybinding }));
            }
            for (const p of planned) {
                this.applied.push(this.keybindings.registerForgeKeybinding({
                    command: p.command,
                    keybinding: p.keybinding,
                    when: p.when,
                    args: p.args
                }));
            }
            this.applied.push(Disposable.create(() => this.keybindings.restoreShadowed()));
            this.appliedSignature = signature;
        }
        this.keybindings.notifyKeybindingsChanged();
    }

    protected unapply(): void {
        this.applied.dispose();
        this.appliedSignature = undefined;
    }

    protected installListeners(): void {
        const onKeyDownCapture = (event: KeyboardEvent) => this.detector.keyDown(event);
        const onKeyUpCapture = (event: KeyboardEvent) => {
            if (this.detector.keyUp(event) && this.activeKeymap === 'webstorm') {
                this.runSpecialTrigger('double-shift');
            }
        };
        const onPointerDown = () => this.detector.interrupt();
        const onBlur = () => this.detector.reset();
        // Bubble phase: Escape gets here only if no keybinding, dialog, popup or widget consumed it.
        const onKeyDownBubble = (event: KeyboardEvent) => this.handleUnhandledEscape(event);

        window.addEventListener('keydown', onKeyDownCapture, true);
        window.addEventListener('keyup', onKeyUpCapture, true);
        window.addEventListener('pointerdown', onPointerDown, true);
        window.addEventListener('blur', onBlur);
        window.addEventListener('keydown', onKeyDownBubble);
        this.listeners.push(Disposable.create(() => {
            window.removeEventListener('keydown', onKeyDownCapture, true);
            window.removeEventListener('keyup', onKeyUpCapture, true);
            window.removeEventListener('pointerdown', onPointerDown, true);
            window.removeEventListener('blur', onBlur);
            window.removeEventListener('keydown', onKeyDownBubble);
        }));
    }

    protected handleUnhandledEscape(event: KeyboardEvent): void {
        if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing
            || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || this.activeKeymap !== 'webstorm') {
            return;
        }
        const target = event.target instanceof HTMLElement ? event.target : undefined;
        if (target?.closest(DIALOG_SELECTOR)) {
            return;
        }
        if (this.runSpecialTrigger('unhandled-escape', target)) {
            event.preventDefault();
        }
    }

    /** Executes the entry with the given special trigger; returns whether a command ran. */
    protected runSpecialTrigger(trigger: 'double-shift' | 'unhandled-escape', target?: HTMLElement): boolean {
        const entry = this.entries.find(e => triggerOf(e) === trigger);
        if (!entry) {
            return false;
        }
        if (entry.when !== undefined && !this.contextKeys.match(entry.when, target)) {
            return false;
        }
        const command = resolveEntryCommand(entry, this.hasCommand);
        const args = entry.args !== undefined ? [entry.args] : [];
        if (command === undefined || !this.commands.isEnabled(command, ...args)) {
            return false;
        }
        this.commands.executeCommand(command, ...args).catch(error => console.error(`forge.keymap: ${command} failed`, error));
        return true;
    }
}
