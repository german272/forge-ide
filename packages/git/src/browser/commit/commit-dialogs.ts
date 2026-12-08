import { AbstractDialog, ConfirmDialog, Dialog } from '@theia/core/lib/browser/dialogs';

/** A message with git's output (hook failure, commit error) and a single Close button. */
export class GitOutputDialog extends AbstractDialog<void> {

    constructor(title: string, message: string, output: string | undefined) {
        super({ title });
        this.node.classList.add('forge-git-output-dialog');
        const text = document.createElement('div');
        text.className = 'forge-git-output-message';
        text.textContent = message;
        this.contentNode.appendChild(text);
        if (output && output.trim()) {
            const pre = document.createElement('pre');
            pre.className = 'forge-git-output';
            pre.textContent = output.trim();
            this.contentNode.appendChild(pre);
        }
        this.appendAcceptButton('Close');
    }

    get value(): void {
        return undefined;
    }
}

export async function showGitOutput(title: string, message: string, output?: string): Promise<void> {
    await new GitOutputDialog(title, message, output).open();
}

const LISTED_FILES = 15;

function fileList(paths: readonly string[]): HTMLElement {
    const list = document.createElement('ul');
    list.className = 'forge-git-dialog-files';
    for (const path of paths.slice(0, LISTED_FILES)) {
        const item = document.createElement('li');
        item.textContent = path;
        list.appendChild(item);
    }
    if (paths.length > LISTED_FILES) {
        const more = document.createElement('li');
        more.className = 'forge-git-dialog-more';
        more.textContent = `… and ${paths.length - LISTED_FILES} more`;
        list.appendChild(more);
    }
    return list;
}

export interface RollbackChoice {
    readonly deleteAdded: boolean;
}

/** Rollback confirmation listing the files; with added files, offers to delete their local copies. */
export async function confirmRollback(paths: readonly string[], addedCount: number): Promise<RollbackChoice | undefined> {
    const content = document.createElement('div');
    content.className = 'forge-git-rollback-dialog';
    const text = document.createElement('div');
    text.textContent = paths.length === 1
        ? 'Roll back the changes of this file? Its changes will be lost.'
        : `Roll back the changes of ${paths.length} files? Their changes will be lost.`;
    content.append(text, fileList(paths));
    let checkbox: HTMLInputElement | undefined;
    if (addedCount > 0) {
        const label = document.createElement('label');
        label.className = 'forge-git-dialog-option';
        checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'forge-git-rollback-delete-added';
        label.append(checkbox, document.createTextNode(` Delete local copies of added files (${addedCount})`));
        content.appendChild(label);
    }
    const confirmed = await new ConfirmDialog({ title: 'Rollback Changes', msg: content, ok: 'Rollback', cancel: Dialog.CANCEL }).open();
    return confirmed ? { deleteAdded: !!checkbox?.checked } : undefined;
}

/** Confirmation with a list (TODOs before commit, deleting a changelist with files). */
export async function confirmWithList(title: string, message: string, items: readonly string[], ok: string): Promise<boolean> {
    const content = document.createElement('div');
    const text = document.createElement('div');
    text.textContent = message;
    content.append(text, fileList(items));
    return !!(await new ConfirmDialog({ title, msg: content, ok, cancel: Dialog.CANCEL }).open());
}
