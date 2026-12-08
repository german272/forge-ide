import * as React from '@theia/core/shared/react';
import { injectable, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { readStartupPhases } from './startup-marks.js';

interface MemoryInfo {
    readonly usedJSHeapSize: number;
}

@injectable()
export class StartupPerformanceWidget extends ReactWidget {

    static readonly ID = 'forge-startup-performance';

    @postConstruct()
    protected init(): void {
        this.id = StartupPerformanceWidget.ID;
        this.title.label = 'Startup Performance';
        this.title.closable = true;
        this.addClass('forge-startup-performance');
    }

    protected render(): React.ReactNode {
        const phases = readStartupPhases();
        const memory = (performance as Performance & { memory?: MemoryInfo }).memory;
        return <div style={{ padding: 16 }}>
            <table>
                <thead><tr><th align='left'>Phase</th><th align='right'>At, ms</th><th align='right'>Delta, ms</th></tr></thead>
                <tbody>
                    {phases.map(phase => <tr key={phase.name}>
                        <td>{phase.name}</td>
                        <td align='right'>{phase.at.toFixed(0)}</td>
                        <td align='right'>{phase.delta.toFixed(0)}</td>
                    </tr>)}
                </tbody>
            </table>
            {memory && <p>Renderer JS heap: {(memory.usedJSHeapSize / 1048576).toFixed(0)} MB</p>}
        </div>;
    }
}
