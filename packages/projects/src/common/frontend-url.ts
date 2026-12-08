/**
 * True when `a` and `b` are the same document and differ at most by the `#fragment`: loading `b` over `a`
 * is then a same-document navigation (no reload), e.g. a welcome view `index.html?…#!empty` that gets a
 * folder `index.html?…#/Users/me/app`. Compared as parsed URLs: Electron reports `Forge%20IDE.app` for
 * the URL we build as `Forge IDE.app` (the packaged app's path has a space).
 */
export function isSameDocumentUrl(a: string, b: string): boolean {
    const documentOf = (url: string): string | undefined => {
        try {
            const parsed = new URL(url);
            parsed.hash = '';
            return parsed.href;
        } catch {
            return undefined;
        }
    };
    const first = documentOf(a);
    return first !== undefined && first === documentOf(b);
}
