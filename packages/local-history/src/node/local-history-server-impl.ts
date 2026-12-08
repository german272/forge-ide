import { inject, injectable } from '@theia/core/shared/inversify';
import type { ForgeLocalHistorySnapshotter } from '@forge/core';
import type { LocalHistoryRevision, LocalHistoryServer } from '../common/local-history-protocol.js';
import { LocalHistoryStore } from './core/history-store.js';

/** RPC adapter over the store (one per backend: every project frontend shares the history). */
@injectable()
export class LocalHistoryServerImpl implements LocalHistoryServer, ForgeLocalHistorySnapshotter {

    @inject(LocalHistoryStore) protected readonly store!: LocalHistoryStore;

    async snapshot(files: readonly string[], label?: string): Promise<void> {
        if (!Array.isArray(files)) {
            return;
        }
        const paths = files.filter((file): file is string => typeof file === 'string');
        await this.store.snapshot(paths, typeof label === 'string' && label ? { kind: 'before-operation', label } : {});
    }

    getHistory(path: string): Promise<LocalHistoryRevision[]> {
        return this.store.history(String(path));
    }

    async getContent(path: string, revisionId: string): Promise<string | undefined> {
        const content = await this.store.content(String(path), String(revisionId));
        return content && content.record.bin !== 1 ? content.bytes.toString('utf8') : undefined;
    }

    async putLabel(projectRoot: string, label: string, files?: string[]): Promise<void> {
        const text = String(label).trim();
        if (!text) {
            return;
        }
        const paths = Array.isArray(files) ? files.filter((file): file is string => typeof file === 'string') : [];
        await this.store.putLabel(String(projectRoot), text, paths);
    }

    revert(path: string, revisionId: string): Promise<boolean> {
        return this.store.revert(String(path), String(revisionId));
    }
}
