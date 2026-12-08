import { inject, injectable } from '@theia/core/shared/inversify';
import { Resource, ResourceResolver } from '@theia/core/lib/common/resource';
import URI from '@theia/core/lib/common/uri';
import { GitRepositories } from '../git-frontend-api.js';
import { revisionQueryOf } from './git-revision-uri.js';

/** Read-only file revision (`git show <ref>:<path>` in the backend). Missing in that revision = empty. */
export class GitRevisionResource implements Resource {

    readonly readOnly = true;

    constructor(
        readonly uri: URI,
        protected readonly load: () => Promise<string | undefined>
    ) { }

    async readContents(): Promise<string> {
        return (await this.load()) ?? '';
    }

    dispose(): void {
        // Nothing to release: the content is fetched on demand.
    }
}

@injectable()
export class GitRevisionResourceResolver implements ResourceResolver {

    @inject(GitRepositories) protected readonly repositories!: GitRepositories;

    resolve(uri: URI): Resource {
        const query = revisionQueryOf(uri);
        if (!query) {
            throw new Error(`Not a git revision URI: ${uri.toString()}`);
        }
        return new GitRevisionResource(uri, () => this.repositories.server.showFile(query.repo, query.path, query.ref));
    }
}
