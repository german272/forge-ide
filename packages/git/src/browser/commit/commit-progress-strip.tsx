import * as React from '@theia/core/shared/react';
import { CommitProgress, formatElapsed } from './commit-progress.js';

/**
 * The strip above the commit message while the before-commit checks and `git commit` run: a running bar
 * on the panel's top edge, the current step with its timer, and Cancel. Re-renders itself (1 s ticks,
 * step changes) so the Commit tool window around it does not.
 */
export function CommitProgressStrip({ progress }: { readonly progress: CommitProgress }): React.ReactElement | null {
    const [, setTick] = React.useState(0);
    React.useEffect(() => {
        const rerender = (): void => setTick(tick => tick + 1);
        const unsubscribe = progress.onChange(rerender);
        const timer = window.setInterval(rerender, 1000);
        return () => {
            unsubscribe();
            window.clearInterval(timer);
        };
    }, [progress]);

    const state = progress.snapshot();
    if (state.finished || !state.step) {
        return null;
    }
    return (
        <div className='forge-commit-progress' role='status' aria-live='polite'>
            <div className='forge-commit-progress-bar' aria-hidden='true' />
            <span className='codicon codicon-loading codicon-modifier-spin forge-commit-progress-spinner' aria-hidden='true' />
            <span className='forge-commit-progress-step' title={state.step}>{state.step}</span>
            <span className='forge-commit-progress-time'>{formatElapsed(state.stepElapsedMs)}</span>
            <button
                type='button'
                className='forge-commit-progress-cancel'
                disabled={state.cancelled}
                title='Stop the checks and the commit; nothing is committed'
                onClick={() => progress.cancel()}>
                Cancel
            </button>
        </div>
    );
}
