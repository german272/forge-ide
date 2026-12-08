/**
 * Chromium feature switches of Electron main (stage 7). `NetworkServiceInProcess2` is the name of Chromium's
 * `kNetworkServiceInProcess` feature: the network service becomes a thread of the browser process. Forge's renderers
 * talk to a local backend and file:// only, so the isolation of a separate process buys little for ~8 MB.
 * FORGE_NETWORK_SERVICE_IN_PROCESS=0 turns it off.
 */
export const NETWORK_SERVICE_IN_PROCESS_FEATURE = 'NetworkServiceInProcess2';
export const NETWORK_SERVICE_IN_PROCESS_ENV = 'FORGE_NETWORK_SERVICE_IN_PROCESS';

/** Comma-separated Chromium feature list with `feature` added once. */
export function mergeFeatureList(existing: string, feature: string): string {
    const features = existing.split(',').map(entry => entry.trim()).filter(entry => entry.length > 0);
    return features.includes(feature) ? features.join(',') : [...features, feature].join(',');
}
