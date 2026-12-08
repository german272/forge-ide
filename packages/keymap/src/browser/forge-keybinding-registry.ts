import { injectable } from '@theia/core/shared/inversify';
import { KeybindingRegistry, KeybindingScope, ScopedKeybinding } from '@theia/core/lib/browser';
import { Disposable } from '@theia/core/lib/common';
import { Keybinding } from '@theia/core/lib/common/keybinding';

/** Decides whether a default-scope binding must stay hidden while a keymap is active. */
export type ShadowPredicate = (binding: Keybinding) => boolean;

/**
 * KeybindingRegistry with the few hooks a replaceable keymap needs and Theia 1.77 does not expose:
 * - hide ("shadow") default-scope bindings and bring them back later, exactly, without matching by
 *   keybinding string as `unregisterKeybinding` does;
 * - keep hiding conflicting bindings that are registered later (VS Code extensions register
 *   theirs when the plugin host starts, long after startup);
 * - fire `onKeybindingsChanged`, so menus and Monaco pick up the change.
 * User (keymaps.json) and workspace scopes are never touched: they keep overriding everything.
 */
@injectable()
export class ForgeKeybindingRegistry extends KeybindingRegistry {

    protected readonly shadowed: ScopedKeybinding[] = [];
    protected readonly forgeOwned = new WeakSet<Keybinding>();
    protected shadowPredicate: ShadowPredicate | undefined;

    /** Registers a binding of the active keymap; it is never shadowed. */
    registerForgeKeybinding(binding: Keybinding): Disposable {
        this.forgeOwned.add(binding);
        return this.doRegisterKeybinding(binding, KeybindingScope.DEFAULT);
    }

    /** Layout-resolved identity of a keybinding string, as used for dispatch; undefined if it cannot be parsed. */
    chordOf(keybinding: string): string | undefined {
        return this.resolvedChord({ command: '', keybinding });
    }

    /** Resolved chord of a registered binding (cached on the binding by Theia). */
    resolvedChord(binding: Keybinding): string | undefined {
        try {
            return this.resolveKeybinding(binding).map(code => code.dispatchString()).join(' ');
        } catch {
            return undefined;
        }
    }

    /**
     * Hides every default-scope binding matching `predicate`, now and when registered later,
     * until {@link restoreShadowed} is called.
     */
    shadowDefaults(predicate: ShadowPredicate): void {
        this.shadowPredicate = predicate;
        const keymap = this.keymaps[KeybindingScope.DEFAULT];
        let removed = false;
        for (let i = keymap.length - 1; i >= 0; i--) {
            const binding = keymap[i];
            if (!this.forgeOwned.has(binding) && predicate(binding)) {
                keymap.splice(i, 1);
                this.shadowed.unshift(binding);
                removed = true;
            }
        }
        if (removed) {
            this.invalidateKeybindingTree();
        }
    }

    /** Puts every shadowed binding back and stops shadowing new ones. */
    restoreShadowed(): void {
        this.shadowPredicate = undefined;
        if (this.shadowed.length === 0) {
            return;
        }
        // Re-insert in reverse so that the original relative order (later registered first) is kept.
        for (const binding of this.shadowed.splice(0).reverse()) {
            this.insertBindingIntoScope(binding, KeybindingScope.DEFAULT);
        }
        this.invalidateKeybindingTree();
    }

    /** Number of currently shadowed bindings (diagnostics and tests). */
    get shadowedCount(): number {
        return this.shadowed.length;
    }

    notifyKeybindingsChanged(): void {
        this.keybindingsChanged.fire(undefined);
    }

    protected override doRegisterKeybinding(binding: Keybinding, scope: KeybindingScope = KeybindingScope.DEFAULT): Disposable {
        if (scope !== KeybindingScope.DEFAULT || !this.shadowPredicate || this.forgeOwned.has(binding) || !this.shadowPredicate(binding)) {
            return super.doRegisterKeybinding(binding, scope);
        }
        const scoped: ScopedKeybinding = Object.assign(binding, { scope });
        this.shadowed.unshift(scoped);
        return Disposable.create(() => {
            const shadowedIndex = this.shadowed.indexOf(scoped);
            if (shadowedIndex !== -1) {
                this.shadowed.splice(shadowedIndex, 1);
                return;
            }
            const keymap = this.keymaps[KeybindingScope.DEFAULT];
            const index = keymap.indexOf(scoped);
            if (index !== -1) {
                keymap.splice(index, 1);
                this.invalidateKeybindingTree();
            }
        });
    }
}
