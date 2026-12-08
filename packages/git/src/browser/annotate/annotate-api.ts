import { injectable } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import type { MenuPath } from '@theia/core/lib/common/menu';
import type { EditorWidget } from '@theia/editor/lib/browser/editor-widget';
import type { GitRepository } from '../../common/git-protocol.js';
import type { FileHistoryEntryArgs } from './annotate-model.js';

/**
 * Symbols and small classes of annotate-frontend-module (stage 6: Annotate and File History). Everything
 * here is tiny and loaded at startup; the annotation gutter and the History view are lazy chunks (`ui/`).
 */

/** The DI container, for the lazily loaded chunks to resolve their services from. */
export const AnnotateContainer = Symbol('ForgeAnnotateContainer');

/** Commands of the History tab (palette: they act on the entry selected in the tab without an argument). */
export namespace FileHistoryCommands {
    export const SHOW_DIFF = 'forge.git.fileHistory.showDiff';
    export const SHOW_IN_LOG = 'forge.git.fileHistory.showInLog';
    export const OPEN_REVISION = 'forge.git.fileHistory.openRevision';
}

/** Context menu of a History tab row (args: FileHistoryEntryArgs). */
export const FILE_HISTORY_CONTEXT_MENU: MenuPath = ['forge-git-file-history-context-menu'];

/** The file of the History tab. */
export interface FileHistoryTarget {
    /** Repository root. */
    readonly repo: string;
    /** Repository-relative path. */
    readonly path: string;
}

/** What the History tab shows and has selected; shared by the startup commands and the lazy view. */
@injectable()
export class FileHistoryState {

    protected currentTarget: FileHistoryTarget | undefined;
    protected currentSelection: FileHistoryEntryArgs | undefined;
    protected readonly onDidChangeTargetEmitter = new Emitter<FileHistoryTarget | undefined>();
    readonly onDidChangeTarget: Event<FileHistoryTarget | undefined> = this.onDidChangeTargetEmitter.event;

    get target(): FileHistoryTarget | undefined {
        return this.currentTarget;
    }

    /** A new target (also the same one again: the view reloads). */
    setTarget(target: FileHistoryTarget): void {
        this.currentTarget = target;
        this.currentSelection = undefined;
        this.onDidChangeTargetEmitter.fire(target);
    }

    get selection(): FileHistoryEntryArgs | undefined {
        return this.currentSelection;
    }

    setSelection(selection: FileHistoryEntryArgs | undefined): void {
        this.currentSelection = selection;
    }
}

/** The annotation gutter (ui/annotate-ui.ts, loaded on the first TOGGLE_ANNOTATE). */
export interface AnnotateUi {
    /** Turns the annotations of an editor on or off; returns the new state. */
    toggle(widget: EditorWidget, repository: GitRepository, path: string): boolean;
    isActive(widget: EditorWidget): boolean;
}
