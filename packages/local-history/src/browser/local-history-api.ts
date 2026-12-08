import type { Event } from '@theia/core/lib/common/event';
import URI from '@theia/core/lib/common/uri';
import { LOCAL_HISTORY_SCHEME, LocalHistoryServer } from '../common/local-history-protocol.js';
import { revisionIdOfQuery, revisionQuery } from '../common/revision-format.js';

/** The frontend container (the lazy UI chunk takes its services from it). */
export const LocalHistoryContainer = Symbol('LocalHistoryContainer');

/** The RPC proxy, created on first use (the first save), not at startup. */
export const LocalHistoryServerProvider = Symbol('LocalHistoryServerProvider');
export type LocalHistoryServerProvider = () => LocalHistoryServer;

/** Snapshots this frontend made (absolute file paths), so an open history view can reload. */
export const LocalHistoryEvents = Symbol('LocalHistoryEvents');
export interface LocalHistoryEvents {
    readonly onDidSnapshot: Event<string>;
}

/** The lazily loaded UI (ui/local-history-ui.ts). */
export interface LocalHistoryUi {
    /** Opens (or reveals) the history view of a file. */
    open(path: string): Promise<void>;
}

/** Id of the history view of a file. */
export function historyViewId(path: string): string {
    return `forge-local-history:${path}`;
}

/** `forge-local-history:<path>?rev=<id>`: read-only content of a revision (the extension picks the language). */
export function historyRevisionUri(path: string, revisionId: string): URI {
    return URI.fromFilePath(path).withScheme(LOCAL_HISTORY_SCHEME).withQuery(revisionQuery(revisionId));
}

export function parseHistoryRevisionUri(uri: URI): { readonly path: string; readonly revisionId: string } | undefined {
    if (uri.scheme !== LOCAL_HISTORY_SCHEME) {
        return undefined;
    }
    const revisionId = revisionIdOfQuery(uri.query);
    return revisionId ? { path: uri.path.fsPath(), revisionId } : undefined;
}
