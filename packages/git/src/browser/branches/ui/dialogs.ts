import { AbstractDialog, ConfirmDialog, DialogError, DialogMode, SingleTextInputDialog } from '@theia/core/lib/browser/dialogs';
import { Message } from '@theia/core/lib/browser/widgets/widget';
import type { GitPullMode } from '../../../common/git-protocol.js';
import { element } from './dom.js';

export async function confirm(title: string, message: string, ok: string): Promise<boolean> {
    const result = await new ConfirmDialog({ title, msg: message, ok, cancel: 'Cancel', maxWidth: 520 }).open();
    return result === true;
}

export async function promptText(options: {
    readonly title: string;
    readonly label: string;
    readonly initialValue?: string;
    readonly placeholder?: string;
    readonly ok: string;
    readonly validate?: (value: string) => string;
}): Promise<string | undefined> {
    const validate = options.validate;
    const dialog = new SingleTextInputDialog({
        title: options.title,
        confirmButtonLabel: options.ok,
        initialValue: options.initialValue,
        placeholder: options.placeholder ?? options.label,
        validate: validate ? (value: string, mode: DialogMode): DialogError => (mode === 'preview' && !value ? '' : validate(value)) : undefined
    });
    dialog.addClass('forge-git-input-dialog');
    const result = await dialog.open();
    return result === undefined ? undefined : result.trim();
}

export interface NewBranchValue {
    readonly name: string;
    readonly checkout: boolean;
}

/** New Branch: name and «Checkout branch» (on by default), like WebStorm's dialog. */
export class NewBranchDialog extends AbstractDialog<NewBranchValue> {

    protected readonly input = element('input', 'theia-input forge-git-dialog-input');
    protected readonly checkbox = element('input');

    constructor(title: string, protected readonly validator: (name: string) => string, initialName = '') {
        super({ title, maxWidth: 480 });
        this.addClass('forge-git-new-branch-dialog');
        this.input.type = 'text';
        this.input.value = initialName;
        this.input.placeholder = 'Branch name';
        this.input.spellcheck = false;
        this.input.setAttribute('aria-label', 'New branch name');
        this.checkbox.type = 'checkbox';
        this.checkbox.checked = true;
        const label = element('label', 'forge-git-dialog-check');
        label.append(this.checkbox, element('span', undefined, 'Checkout branch'));
        this.contentNode.append(this.input, label);
        this.appendCloseButton('Cancel');
        this.appendAcceptButton('Create');
    }

    get value(): NewBranchValue {
        return { name: this.input.value.trim(), checkout: this.checkbox.checked };
    }

    protected override isValid(value: NewBranchValue, mode: DialogMode): DialogError {
        if (mode === 'preview' && !value.name) {
            return '';
        }
        return this.validator(value.name);
    }

    protected override onAfterAttach(msg: Message): void {
        super.onAfterAttach(msg);
        this.addUpdateListener(this.input, 'input');
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.input.focus();
        this.input.select();
    }
}

export interface PullValue {
    readonly mode: GitPullMode;
}

/** Pull…: what is pulled into what, and merge / rebase (default from forge.git.pullMode). */
export class PullDialog extends AbstractDialog<PullValue> {

    protected readonly merge = element('input');
    protected readonly rebase = element('input');

    constructor(description: string, mode: GitPullMode) {
        super({ title: 'Pull', maxWidth: 480 });
        this.addClass('forge-git-pull-dialog');
        this.contentNode.append(element('div', 'forge-git-dialog-text', description));
        const group = element('div', 'forge-git-dialog-options');
        group.setAttribute('role', 'radiogroup');
        group.setAttribute('aria-label', 'Pull mode');
        for (const [input, value, text] of [[this.merge, 'merge', 'Merge incoming changes'], [this.rebase, 'rebase', 'Rebase local commits onto incoming changes']] as const) {
            input.type = 'radio';
            input.name = 'forge-git-pull-mode';
            input.value = value;
            input.checked = value === mode;
            const label = element('label', 'forge-git-dialog-check');
            label.append(input, element('span', undefined, text));
            group.append(label);
        }
        this.contentNode.append(group);
        this.appendCloseButton('Cancel');
        this.appendAcceptButton('Pull');
    }

    get value(): PullValue {
        return { mode: this.rebase.checked ? 'rebase' : 'merge' };
    }
}
