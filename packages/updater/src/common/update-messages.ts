import type { UpdateState } from './update-protocol.js';

/** User-facing texts of the updater (pure, shared by the status bar and the notifications). */

export function formatBytes(bytes: number): string {
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(0)} KB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function downloadPercent(receivedBytes: number, totalBytes: number | undefined): number | undefined {
    return totalBytes && totalBytes > 0 ? Math.min(100, Math.floor((receivedBytes / totalBytes) * 100)) : undefined;
}

export interface StatusText {
    readonly text: string;
    readonly tooltip: string;
}

/** Status bar item: only while downloading and when ready (undefined = no item). */
export function updateStatusText(state: UpdateState): StatusText | undefined {
    switch (state.kind) {
        case 'downloading': {
            const percent = downloadPercent(state.receivedBytes, state.totalBytes);
            const progress = percent !== undefined ? `${percent}%` : formatBytes(state.receivedBytes);
            return { text: `$(sync~spin) Updating ${progress}`, tooltip: `Downloading Forge IDE ${state.version}: ${progress}` };
        }
        case 'ready':
            return state.installBlockedReason
                ? { text: `$(info) Update ${state.version} downloaded`, tooltip: state.installBlockedReason }
                : { text: '$(arrow-circle-up) Restart to Update', tooltip: `Forge IDE ${state.version} is downloaded and verified: restart to install it` };
        default:
            return undefined;
    }
}

export function availableMessage(version: string, currentVersion: string | undefined, sizeBytes: number | undefined): string {
    const size = sizeBytes !== undefined ? ` (${formatBytes(sizeBytes)})` : '';
    const current = currentVersion ? ` You have ${currentVersion}.` : '';
    return `Forge IDE ${version} is available${size}.${current}`;
}

export function readyMessage(version: string, installBlockedReason: string | undefined): string {
    return installBlockedReason
        ? `Forge IDE ${version} was downloaded and verified. ${installBlockedReason}`
        : `Forge IDE ${version} is ready to install. Restart Forge IDE to update.`;
}

export function upToDateMessage(currentVersion: string): string {
    return `Forge IDE is up to date (${currentVersion}).`;
}
