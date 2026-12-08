import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { forgeHomeDir } from '@forge/core';
import type { ProjectPluginSettings } from '../../common/enablement-protocol.js';
import {
    isSafeProjectId, parseProjectPluginsFile, PROJECT_PLUGINS_FILE, ProjectPluginsFile, serializeProjectPluginsFile,
    toSettings, withPluginDisabled
} from '../../common/runtime/enablement-model.js';

/**
 * Per-project plugin settings on disk: `<FORGE_HOME>/projects/<projectId>/plugins.json` (next to the project's
 * state.json of packages/projects). Writes of one project are serialized and atomic (temp file + rename).
 */
export class PluginEnablementStore {

    protected readonly queues = new Map<string, Promise<unknown>>();

    constructor(protected readonly forgeHome: string = forgeHomeDir(process.env, os.homedir())) { }

    fileOf(projectId: string): string {
        if (!isSafeProjectId(projectId)) {
            throw new Error(`Invalid project id: ${projectId}`);
        }
        return path.join(this.forgeHome, 'projects', projectId, PROJECT_PLUGINS_FILE);
    }

    async read(projectId: string): Promise<ProjectPluginSettings> {
        return toSettings(await this.readFile(projectId));
    }

    setDisabled(projectId: string, pluginId: string, disabled: boolean): Promise<ProjectPluginSettings> {
        return this.serialize(projectId, async () => {
            const current = await this.readFile(projectId);
            const next = withPluginDisabled(current, pluginId, disabled);
            await this.writeFile(projectId, next);
            return toSettings(next);
        });
    }

    protected async readFile(projectId: string): Promise<ProjectPluginsFile> {
        const file = this.fileOf(projectId);
        try {
            return parseProjectPluginsFile(await fs.promises.readFile(file, 'utf8'));
        } catch {
            return parseProjectPluginsFile(undefined);
        }
    }

    protected async writeFile(projectId: string, content: ProjectPluginsFile): Promise<void> {
        const file = this.fileOf(projectId);
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        const temp = `${file}.${process.pid}.tmp`;
        await fs.promises.writeFile(temp, serializeProjectPluginsFile(content));
        await fs.promises.rename(temp, file);
    }

    protected serialize<T>(projectId: string, work: () => Promise<T>): Promise<T> {
        const previous = this.queues.get(projectId) ?? Promise.resolve();
        const next = previous.then(work, work);
        const settled = next.catch(() => undefined);
        this.queues.set(projectId, settled);
        settled.then(() => {
            if (this.queues.get(projectId) === settled) {
                this.queues.delete(projectId);
            }
        });
        return next;
    }
}
