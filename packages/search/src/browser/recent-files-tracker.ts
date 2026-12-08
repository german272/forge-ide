import { inject, injectable } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { FileChangeType } from '@theia/filesystem/lib/common/files';
import { FileService } from '@theia/filesystem/lib/browser/file-service';

const LIMIT = 100;
const IGNORED = /\/(\.git|node_modules)\//;

/**
 * Files changed (saved or modified on disk) in this session, most recent first: the
 * "Recently Changed Files" scope. Only listens to file events; costs nothing until searched.
 */
@injectable()
export class RecentFilesTracker implements FrontendApplicationContribution {

    @inject(FileService) protected readonly fileService!: FileService;

    protected recent: string[] = [];

    onStart(): void {
        this.fileService.onDidFilesChange(event => {
            const touched = event.changes
                .filter(change => change.type !== FileChangeType.DELETED && change.resource.scheme === 'file')
                .map(change => change.resource.toString())
                .filter(uri => !IGNORED.test(uri));
            const deleted = new Set(event.changes.filter(change => change.type === FileChangeType.DELETED).map(change => change.resource.toString()));
            if (touched.length === 0 && deleted.size === 0) {
                return;
            }
            const fresh = new Set(touched);
            this.recent = [...touched, ...this.recent.filter(uri => !fresh.has(uri) && !deleted.has(uri))].slice(0, LIMIT);
        });
    }

    get files(): readonly string[] {
        return this.recent;
    }
}
