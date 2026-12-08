import * as React from '@theia/core/shared/react';
import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { AboutDialog, AboutDialogProps } from '@theia/core/lib/browser/about-dialog';
import { Message } from '@theia/core/lib/browser/widgets/widget';
import { DEFAULT_SUPPORTED_API_VERSION } from '@theia/core/shared/@theia/application-package/lib/api';
import { VSXEnvironment } from '@theia/vsx-registry/lib/common/vsx-environment';
import { aboutLines, AboutVersions, electronVersionFromUserAgent, theiaVersionFrom } from '../../common/window/about-versions.js';

/**
 * About with the versions that matter for plugins: Forge IDE (the app package), Eclipse Theia (`@theia/core`),
 * Electron and the VS Code API Theia implements (the backend's value, which `VSCODE_API_VERSION` may override).
 */
@injectable()
export class ForgeAboutDialog extends AboutDialog {

    @inject(VSXEnvironment) @optional() protected readonly vsxEnvironment: VSXEnvironment | undefined;

    protected vscodeApiVersion: string = DEFAULT_SUPPORTED_API_VERSION;
    protected apiVersionRequested = false;

    // Inversify needs the constructor parameters of a subclass declared again.
    constructor(@inject(AboutDialogProps) props: AboutDialogProps) {
        super(props);
    }

    /** The backend's API version is asked for when About opens, not at startup (the dialog is created eagerly). */
    protected override onAfterAttach(msg: Message): void {
        super.onAfterAttach(msg);
        if (!this.apiVersionRequested && this.vsxEnvironment) {
            this.apiVersionRequested = true;
            this.vsxEnvironment.getVscodeApiVersion().then(version => {
                this.vscodeApiVersion = version || DEFAULT_SUPPORTED_API_VERSION;
                this.update();
            }, () => undefined);
        }
    }

    protected versions(): AboutVersions {
        return {
            forge: this.applicationInfo?.version,
            theia: theiaVersionFrom(this.extensionsInfos),
            electron: electronVersionFromUserAgent(navigator.userAgent),
            vscodeApi: this.vscodeApiVersion
        };
    }

    protected override renderHeader(): React.ReactNode {
        return <>
            <h3>Versions</h3>
            <div className='about-details forge-about-versions'>
                {aboutLines(this.versions()).map(line => <p key={line.key} data-about={line.key}>{`${line.label}: ${line.value}`}</p>)}
            </div>
        </>;
    }
}
