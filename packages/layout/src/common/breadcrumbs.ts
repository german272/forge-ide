/** Breadcrumbs of the active editor for the status bar: `project › src › … › file`. Pure logic. */

export interface BreadcrumbRoot {
    /** Root folder URI, e.g. `file:///home/me/shop-api`. */
    readonly uri: string;
    /** Name shown as the first segment (the project name). */
    readonly name: string;
}

export const BREADCRUMB_SEPARATOR = ' › ';
export const BREADCRUMB_ELLIPSIS = '…';

function trimTrailingSlash(uri: string): string {
    return uri.endsWith('/') ? uri.slice(0, -1) : uri;
}

function decodeSegment(segment: string): string {
    try {
        return decodeURIComponent(segment);
    } catch {
        return segment;
    }
}

function pathOf(uri: string): string {
    const schemeEnd = uri.indexOf('://');
    if (schemeEnd < 0) {
        return uri;
    }
    const afterAuthority = uri.indexOf('/', schemeEnd + 3);
    return afterAuthority < 0 ? '' : uri.slice(afterAuthority);
}

/**
 * Segments from the workspace root that contains `fileUri` (the longest matching root wins in a
 * multi-root workspace). A file outside every root shows its absolute path segments.
 */
export function computeBreadcrumbs(roots: readonly BreadcrumbRoot[], fileUri: string): string[] {
    const file = trimTrailingSlash(fileUri);
    let best: BreadcrumbRoot | undefined;
    let bestLength = -1;
    for (const root of roots) {
        const rootUri = trimTrailingSlash(root.uri);
        if ((file === rootUri || file.startsWith(rootUri + '/')) && rootUri.length > bestLength) {
            best = root;
            bestLength = rootUri.length;
        }
    }
    if (best) {
        const relative = file.slice(bestLength + 1);
        const rest = relative.length > 0 ? relative.split('/').filter(s => s.length > 0).map(decodeSegment) : [];
        return [best.name, ...rest];
    }
    return pathOf(file).split('/').filter(s => s.length > 0).map(decodeSegment);
}

/** Keeps the first segment and the last `tail` ones when the path is long: `shop-api › … › user › a.ts`. */
export function collapseBreadcrumbs(segments: readonly string[], maxSegments = 6): string[] {
    if (segments.length <= maxSegments || maxSegments < 3) {
        return [...segments];
    }
    const tail = maxSegments - 2;
    return [segments[0], BREADCRUMB_ELLIPSIS, ...segments.slice(segments.length - tail)];
}

/** Status bar text; `$(` would be read as an icon by Theia's label parser, so it is defused. */
export function formatBreadcrumbs(segments: readonly string[]): string {
    return segments.map(segment => segment.replace(/\$\(/g, '$​(')).join(BREADCRUMB_SEPARATOR);
}
