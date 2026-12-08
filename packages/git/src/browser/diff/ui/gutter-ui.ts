import '../../../../src/browser/diff/style/gutter.css';
import { interfaces } from '@theia/core/shared/inversify';
import { CommandRegistry } from '@theia/core/lib/common/command';
import type { EditorWidget } from '@theia/editor/lib/browser/editor-widget';
import { MonacoDiffEditor } from '@theia/monaco/lib/browser/monaco-diff-editor';
import { MonacoEditor } from '@theia/monaco/lib/browser/monaco-editor';
import type { GitRepository } from '../../../common/git-protocol.js';
import { GitRepositories } from '../../git-frontend-api.js';
import type { GutterUi } from '../diff-api.js';
import { relativeRepoPath } from '../logic/revision-query.js';
import { GutterController, GutterServices } from './gutter-controller.js';

/** Loaded with a dynamic import on the first editor of a file inside a git repository. */
export function createGutterUi(container: interfaces.Container): GutterUi {
    return new GutterUiImpl({
        repositories: container.get<GitRepositories>(GitRepositories),
        commands: container.get<CommandRegistry>(CommandRegistry)
    });
}

class GutterUiImpl implements GutterUi {

    protected readonly controllers = new Map<EditorWidget, GutterController>();

    constructor(protected readonly services: GutterServices) { }

    attach(widget: EditorWidget, repository: GitRepository): void {
        const editor = widget.editor;
        if (this.controllers.has(widget) || widget.isDisposed || editor.uri.scheme !== 'file'
            || !(editor instanceof MonacoEditor) || editor instanceof MonacoDiffEditor) {
            return;
        }
        const path = relativeRepoPath(repository.root, editor.uri.path.fsPath());
        if (!path) {
            return;
        }
        const controller = new GutterController(widget, editor, repository, path, this.services);
        this.controllers.set(widget, controller);
        widget.disposed.connect(() => {
            this.controllers.delete(widget);
            controller.dispose();
        });
    }

    isAttached(widget: EditorWidget): boolean {
        return this.controllers.has(widget);
    }
}
