import * as monaco from '@theia/monaco-editor-core';
import { StandaloneServices } from '@theia/monaco-editor-core/esm/vs/editor/standalone/browser/standaloneServices.js';
import { IUndoRedoService, IWorkspaceUndoRedoElement, UndoRedoElementType } from '@theia/monaco-editor-core/esm/vs/platform/undoRedo/common/undoRedo.js';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { IReference } from '@theia/monaco-editor-core/esm/vs/base/common/lifecycle.js';
import URI from '@theia/core/lib/common/uri';
import { MonacoEditorModel } from '@theia/monaco/lib/browser/monaco-editor-model';
import { expandReplacement, replacementEdits } from '../../common/replace.js';
import { LineMatch } from '../../common/search-protocol.js';
import { findOccurrences } from '../../common/text-search.js';
import { FindServices } from './find-services.js';

interface EditOp {
    readonly range: monaco.IRange;
    readonly text: string;
}

interface FileChange {
    readonly model: MonacoEditorModel;
    /** Edits that take the file to the other state (after replace ↔ before replace). */
    next: EditOp[];
    /** The file had no unsaved changes before: it is saved after replace, undo and redo. */
    readonly save: boolean;
}

export interface ReplaceSummary {
    readonly occurrences: number;
    readonly files: number;
}

/**
 * Replace in Files. All files of one Replace All change through their Monaco models and one
 * workspace undo element covering every file is pushed to Monaco's undo/redo service, so a single
 * Ctrl/Cmd+Z in any of the affected editors restores all files (and saves the ones that were saved).
 * The element has no `split`, so Monaco never asks "undo in this file only?".
 *
 * The models of the last replacement stay referenced: disposing a model drops its undo elements.
 */
export class ReplaceService implements Disposable {

    protected lastReplace = new DisposableCollection();

    constructor(protected readonly services: FindServices) { }

    /** Files of `fileUris` without an editor: Replace All asks before changing those. */
    closedFiles(fileUris: readonly string[]): string[] {
        const open = new Set(this.services.editorManager.all.map(editor => editor.getResourceUri()?.toString()));
        return fileUris.filter(uri => !open.has(uri));
    }

    async replaceAll(fileUris: readonly string[], regex: RegExp, template: string, useGroups: boolean): Promise<ReplaceSummary> {
        const references = await Promise.all(fileUris.map(uri => this.services.textModelService.createModelReference(new URI(uri))
            .catch((): IReference<MonacoEditorModel> | undefined => undefined)));
        const keep = new DisposableCollection();
        const changes: FileChange[] = [];
        let occurrences = 0;
        for (const reference of references) {
            if (!reference) {
                continue;
            }
            const model = reference.object;
            const textModel = model.textEditorModel;
            const found = model.readOnly ? [] : findOccurrences(textModel.getValue(), regex);
            if (found.length === 0) {
                reference.dispose();
                continue;
            }
            keep.push(reference);
            const ops: EditOp[] = replacementEdits(found, template, useGroups).map(edit => ({
                range: monaco.Range.fromPositions(textModel.getPositionAt(edit.start), textModel.getPositionAt(edit.end)),
                text: edit.text
            }));
            const change: FileChange = { model, next: ops, save: !model.dirty };
            this.apply(change);
            changes.push(change);
            occurrences += found.length;
        }
        if (changes.length === 0) {
            keep.dispose();
            return { occurrences: 0, files: 0 };
        }
        await this.saveChanged(changes);
        this.lastReplace.dispose();
        this.lastReplace = keep;

        const element: IWorkspaceUndoRedoElement = {
            type: UndoRedoElementType.Workspace,
            resources: changes.map(change => change.model.textEditorModel.uri),
            label: 'Replace in Files',
            code: 'forge.replaceInFiles',
            undo: () => this.flip(changes),
            redo: () => this.flip(changes)
        };
        StandaloneServices.get(IUndoRedoService).pushElement(element);
        return { occurrences, files: changes.length };
    }

    /** Replaces one occurrence (the "Replace" button); undoable in its file like any edit. */
    async replaceOne(fileUri: string, match: LineMatch, regex: RegExp, template: string, useGroups: boolean): Promise<boolean> {
        const reference = await this.services.textModelService.createModelReference(new URI(fileUri));
        try {
            const model = reference.object;
            const textModel = model.textEditorModel;
            if (model.readOnly || match.line > textModel.getLineCount()) {
                return false;
            }
            const lineText = textModel.getLineContent(match.line);
            const occurrence = findOccurrences(lineText, regex).find(entry => entry.start === match.column);
            if (!occurrence) {
                return false;
            }
            const wasDirty = model.dirty;
            const range = new monaco.Range(match.line, occurrence.start + 1, match.line, occurrence.end + 1);
            textModel.pushStackElement();
            textModel.pushEditOperations([], [{ range, text: expandReplacement(template, occurrence, useGroups) }], () => null);
            textModel.pushStackElement();
            if (!wasDirty) {
                await model.save();
            }
            return true;
        } finally {
            reference.dispose();
        }
    }

    dispose(): void {
        this.lastReplace.dispose();
    }

    /** Applies the pending edits of a file and keeps their inverse for the next flip. */
    protected apply(change: FileChange): void {
        const textModel = change.model.textEditorModel;
        textModel.pushStackElement();
        const inverse = textModel.applyEdits(change.next.map(op => ({ range: op.range, text: op.text })), true);
        change.next = inverse.map(op => ({ range: op.range, text: op.text ?? '' }));
    }

    protected flip(changes: FileChange[]): Promise<void> {
        changes.forEach(change => this.apply(change));
        return this.saveChanged(changes);
    }

    protected async saveChanged(changes: FileChange[]): Promise<void> {
        await Promise.all(changes.filter(change => change.save).map(change => change.model.save().catch(error =>
            console.error(`Forge: could not save ${change.model.uri}`, error))));
    }
}
