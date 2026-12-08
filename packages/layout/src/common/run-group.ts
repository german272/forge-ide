/** Run configurations of the title bar run group (pure logic). */

/** A run configuration shown in the title bar (stage 3: a project script). */
export interface RunConfiguration {
    readonly id: string;
    /** Name in the selector, e.g. `dev`. */
    readonly label: string;
    /** Command line, shown in the picker and the tooltip. */
    readonly detail?: string;
    /** Where it comes from, e.g. `npm`, `make`. */
    readonly source?: string;
    readonly pinned: boolean;
    readonly running: boolean;
    /** The last run failed. */
    readonly failed: boolean;
}

/** Title bar view of the run group (pure). */
export interface RunGroupView {
    readonly enabled: boolean;
    readonly label: string;
    readonly selected?: RunConfiguration;
    readonly canRun: boolean;
    readonly canStop: boolean;
}

export function runGroupView(provider: { readonly configurations: readonly RunConfiguration[]; readonly selectedId: string | undefined } | undefined): RunGroupView {
    const configurations = provider?.configurations ?? [];
    if (!provider || configurations.length === 0) {
        return { enabled: false, label: 'No configurations', canRun: false, canStop: false };
    }
    const selected = configurations.find(configuration => configuration.id === provider.selectedId) ?? configurations[0];
    return { enabled: true, label: selected.label, selected, canRun: true, canStop: selected.running };
}
