import { AbstractDialog } from '@theia/core/lib/browser/dialogs';
import { Message } from '@theia/core/lib/browser/widgets/widget';
import type { GitResetMode } from '../../../common/git-advanced-protocol.js';
import { element } from '../../branches/ui/dom.js';

interface ResetModeOption {
    readonly mode: GitResetMode;
    readonly label: string;
    readonly description: string;
}

/** The modes and descriptions of WebStorm's «Git Reset» dialog. */
export const RESET_MODE_OPTIONS: readonly ResetModeOption[] = [
    { mode: 'soft', label: 'Soft', description: 'Files won\'t change, differences will be staged for commit.' },
    { mode: 'mixed', label: 'Mixed', description: 'Files won\'t change, differences won\'t be staged.' },
    {
        mode: 'hard', label: 'Hard',
        description: 'Files will be reverted to the state of the selected commit. Warning: any local changes will be lost.'
    },
    { mode: 'keep', label: 'Keep', description: 'Files will be reverted to the state of the selected commit, but local changes will be kept intact.' }
];

/** «Git Reset»: the current branch to a commit, with Soft / Mixed (default) / Hard / Keep. */
export class ResetDialog extends AbstractDialog<GitResetMode> {

    protected readonly inputs = new Map<GitResetMode, HTMLInputElement>();

    constructor(description: string) {
        super({ title: 'Git Reset', maxWidth: 560 });
        this.addClass('forge-reset-dialog');
        this.contentNode.append(
            element('div', 'forge-git-dialog-text forge-reset-target', description),
            element('div', 'forge-git-dialog-text',
                'This will reset the current branch head to the selected commit, and update the working tree and the index according to the selected mode:')
        );
        const group = element('div', 'forge-reset-modes');
        group.setAttribute('role', 'radiogroup');
        group.setAttribute('aria-label', 'Reset mode');
        for (const option of RESET_MODE_OPTIONS) {
            const input = element('input');
            input.type = 'radio';
            input.name = 'forge-reset-mode';
            input.value = option.mode;
            input.checked = option.mode === 'mixed';
            this.inputs.set(option.mode, input);
            const label = element('label', 'forge-reset-mode');
            label.dataset.mode = option.mode;
            const text = element('span', 'forge-reset-mode-text');
            text.append(element('span', 'forge-reset-mode-label', option.label), element('span', 'forge-reset-mode-description', option.description));
            label.append(input, text);
            group.append(label);
        }
        this.contentNode.append(group);
        this.appendCloseButton('Cancel');
        this.appendAcceptButton('Reset').classList.add('forge-reset-accept');
    }

    get value(): GitResetMode {
        for (const [mode, input] of this.inputs) {
            if (input.checked) {
                return mode;
            }
        }
        return 'mixed';
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.inputs.get(this.value)?.focus();
    }
}
