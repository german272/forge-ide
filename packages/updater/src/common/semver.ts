/** Minimal SemVer 2.0 parsing and comparison (no dependency): enough to compare release versions. */

export interface SemVer {
    readonly major: number;
    readonly minor: number;
    readonly patch: number;
    /** Dot-separated pre-release identifiers (`1.0.0-beta.2` → ['beta', '2']); empty for a release. */
    readonly prerelease: readonly string[];
}

const SEMVER = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** Parses `1.2.3`, `v1.2.3`, `1.2.3-rc.1+build.5`; undefined for anything else. Build metadata is ignored. */
export function parseSemver(text: string): SemVer | undefined {
    const match = SEMVER.exec(text.trim());
    if (!match) {
        return undefined;
    }
    return {
        major: Number(match[1]),
        minor: Number(match[2]),
        patch: Number(match[3]),
        prerelease: match[4] ? match[4].split('.') : []
    };
}

function compareIdentifiers(a: string, b: string): number {
    const aNumeric = /^\d+$/.test(a);
    const bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) {
        return Math.sign(Number(a) - Number(b));
    }
    if (aNumeric !== bNumeric) {
        // Numeric identifiers have lower precedence than alphanumeric ones.
        return aNumeric ? -1 : 1;
    }
    return a < b ? -1 : a > b ? 1 : 0;
}

/** -1, 0 or 1 by SemVer precedence (a pre-release is lower than its release). */
export function compareSemver(a: SemVer, b: SemVer): number {
    for (const key of ['major', 'minor', 'patch'] as const) {
        if (a[key] !== b[key]) {
            return a[key] < b[key] ? -1 : 1;
        }
    }
    if (a.prerelease.length === 0 || b.prerelease.length === 0) {
        return a.prerelease.length === b.prerelease.length ? 0 : a.prerelease.length === 0 ? 1 : -1;
    }
    const length = Math.max(a.prerelease.length, b.prerelease.length);
    for (let i = 0; i < length; i++) {
        if (i >= a.prerelease.length) {
            return -1;
        }
        if (i >= b.prerelease.length) {
            return 1;
        }
        const result = compareIdentifiers(a.prerelease[i], b.prerelease[i]);
        if (result !== 0) {
            return result;
        }
    }
    return 0;
}

/** True when `candidate` is a valid version strictly newer than `current`; an unparsable one is never newer. */
export function isNewerVersion(candidate: string, current: string): boolean {
    const next = parseSemver(candidate);
    const now = parseSemver(current);
    if (!next) {
        return false;
    }
    return !now || compareSemver(next, now) > 0;
}
