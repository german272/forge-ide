import { injectable } from '@theia/core/shared/inversify';
import { VSXExtensionsContribution } from '@theia/vsx-registry/lib/browser/vsx-extensions-contribution';

/**
 * Theia's Extensions view stays, but its own «install the recommended extensions» toast is replaced by the
 * Plugins window's notification (plugins-recommendations.ts), so a project doesn't get both.
 */
@injectable()
export class ForgeVSXExtensionsContribution extends VSXExtensionsContribution {

    protected override async showRecommendedToast(): Promise<void> {
        // The Plugins window announces recommendations.
    }
}
