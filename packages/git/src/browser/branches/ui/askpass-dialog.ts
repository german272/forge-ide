import '../../../../src/browser/branches/style/branches.css';
import { AbstractDialog } from '@theia/core/lib/browser/dialogs';
import { Message } from '@theia/core/lib/browser/widgets/widget';
import type { GitAskpassRequest } from '../../../common/git-protocol.js';
import { element } from './dom.js';

/**
 * Modal credentials prompt for git / ssh (username, password, passphrase). The value goes straight back
 * to the backend via GitServer.answerAskpass and is not stored by Forge itself: an SSH key passphrase is
 * kept by ssh in the agent and the macOS Keychain (node/core/ssh-keychain.ts), an HTTPS password by the
 * system credential helper, as with git in a terminal.
 */
export class AskpassDialog extends AbstractDialog<string> {

    protected readonly input = element('input', 'theia-input forge-askpass-input');

    constructor(protected readonly request: GitAskpassRequest, repoName: string | undefined) {
        super({ title: repoName ? `Git Credentials — ${repoName}` : 'Git Credentials', maxWidth: 520 });
        this.addClass('forge-askpass-dialog');
        const prompt = request.prompt.trim().replace(/:$/, '');
        this.contentNode.append(element('div', 'forge-askpass-prompt', prompt));
        this.input.type = request.secret ? 'password' : 'text';
        this.input.autocomplete = 'off';
        this.input.spellcheck = false;
        this.input.setAttribute('aria-label', prompt);
        this.contentNode.append(this.input);
        this.appendCloseButton('Cancel');
        this.appendAcceptButton('OK').classList.add('forge-askpass-ok');
    }

    get value(): string {
        return this.input.value;
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.input.focus();
    }
}

/** Shows the dialog; undefined = cancelled. */
export async function showAskpassDialog(request: GitAskpassRequest, repoName: string | undefined): Promise<string | undefined> {
    return new AskpassDialog(request, repoName).open();
}
