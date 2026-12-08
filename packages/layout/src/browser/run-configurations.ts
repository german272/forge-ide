import type { Event } from '@theia/core/lib/common/event';
import type { RunConfiguration } from '../common/run-group.js';

export type { RunConfiguration } from '../common/run-group.js';
export { runGroupView } from '../common/run-group.js';
export type { RunGroupView } from '../common/run-group.js';

/**
 * Source of the title bar's run configurations. Optional: without a provider the run group stays
 * disabled. Bound by a feature package (`terminal` provides project scripts), so `layout` does not
 * depend on it.
 */
export const RunConfigurationProvider = Symbol('RunConfigurationProvider');
export interface RunConfigurationProvider {
    readonly onDidChange: Event<void>;
    /** In display order (pinned first). */
    readonly configurations: readonly RunConfiguration[];
    readonly selectedId: string | undefined;
    select(id: string): void;
    /** Runs it (shows its terminal if it already runs); `restart` restarts a running one. */
    run(id: string, options?: { readonly restart?: boolean }): Promise<void>;
    stop(id: string): Promise<void>;
    togglePinned(id: string): void;
}
