import { MessageLoop, Widget } from '@theia/core/lib/browser/widgets/widget';
import type { TerminalWidget } from '@theia/terminal/lib/browser/base/terminal-widget';
import { TerminalWidgetImpl } from '@theia/terminal/lib/browser/terminal-widget-impl';

export type XTerm = ReturnType<TerminalWidgetImpl['getTerminal']>;

/** The xterm of a Theia terminal widget (only Theia's implementation exposes it). */
export function xtermOf(widget: TerminalWidget | undefined): XTerm | undefined {
    return widget instanceof TerminalWidgetImpl && !widget.isDisposed ? widget.getTerminal() : undefined;
}

/**
 * Focuses the terminal synchronously. Theia opens the xterm in a (posted) update request; on the
 * first show we process that request now, so focus does not wait for the next frame.
 */
export function focusTerminal(widget: TerminalWidget): void {
    if (widget.isDisposed) {
        return;
    }
    const term = xtermOf(widget);
    if (!term) {
        widget.activate();
        return;
    }
    if (!term.textarea && widget.isVisible && widget.isAttached) {
        MessageLoop.sendMessage(widget, Widget.Msg.UpdateRequest);
    }
    term.focus();
}

/** The terminal shows a full-screen application (vim, less, htop) in the alternate screen buffer. */
export function isAltScreen(widget: TerminalWidget | undefined): boolean {
    return xtermOf(widget)?.buffer.active.type === 'alternate';
}
