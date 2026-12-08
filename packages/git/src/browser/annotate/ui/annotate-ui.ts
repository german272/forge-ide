import '../../../../src/browser/annotate/style/annotate.css';
import { interfaces } from '@theia/core/shared/inversify';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import type { EditorWidget } from '@theia/editor/lib/browser/editor-widget';
import { MonacoDiffEditor } from '@theia/monaco/lib/browser/monaco-diff-editor';
import { MonacoEditor } from '@theia/monaco/lib/browser/monaco-editor';
import type { GitRepository } from '../../../common/git-protocol.js';
import { GitRepositories } from '../../git-frontend-api.js';
import type { AnnotateUi } from '../annotate-api.js';
import { AnnotateController, AnnotateServices } from './annotate-controller.js';

/** Loaded with a dynamic import on the first TOGGLE_ANNOTATE. */
export function createAnnotateUi(container: interfaces.Container): AnnotateUi {
    return new AnnotateUiImpl({
        repositories: container.get<GitRepositories>(GitRepositories),
        commands: container.get<CommandRegistry>(CommandRegistry),
        messages: container.get<MessageService>(MessageService)
    });
}

class AnnotateUiImpl implements AnnotateUi {

    protected readonly controllers = new Map<EditorWidget, AnnotateController>();

    constructor(protected readonly services: AnnotateServices) { }

    toggle(widget: EditorWidget, repository: GitRepository, path: string): boolean {
        const existing = this.controllers.get(widget);
        if (existing) {
            existing.dispose();
            return false;
        }
        const editor = widget.editor;
        if (widget.isDisposed || !(editor instanceof MonacoEditor) || editor instanceof MonacoDiffEditor) {
            return false;
        }
        const controller = new AnnotateController(widget, editor, repository, path, this.services);
        this.controllers.set(widget, controller);
        const dispose = (): void => controller.dispose();
        widget.disposed.connect(dispose);
        controller.onDispose(() => {
            this.controllers.delete(widget);
            widget.disposed.disconnect(dispose);
        });
        return true;
    }

    isActive(widget: EditorWidget): boolean {
        return this.controllers.has(widget);
    }
}
