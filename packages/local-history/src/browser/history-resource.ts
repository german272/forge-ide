import { inject, injectable } from '@theia/core/shared/inversify';
import { Resource, ResourceResolver } from '@theia/core/lib/common/resource';
import URI from '@theia/core/lib/common/uri';
import { LocalHistoryServerProvider, parseHistoryRevisionUri } from './local-history-api.js';

/** Read-only content of a Local History revision (empty when unknown or binary). */
export class LocalHistoryRevisionResource implements Resource {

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

/** Resolves `forge-local-history:` URIs through the backend store. */
@injectable()
export class LocalHistoryResourceResolver implements ResourceResolver {

    @inject(LocalHistoryServerProvider) protected readonly server!: LocalHistoryServerProvider;

    resolve(uri: URI): Resource {
        const revision = parseHistoryRevisionUri(uri);
        if (!revision) {
            throw new Error(`Not a Local History URI: ${uri.toString()}`);
        }
        return new LocalHistoryRevisionResource(uri, () => this.server().getContent(revision.path, revision.revisionId));
    }
}
