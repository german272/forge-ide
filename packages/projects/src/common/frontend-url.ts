/**
 * True when `a` and `b` are the same document and differ at most by the `#fragment`: loading `b` over `a`
 * is then a same-document navigation (no reload), e.g. a welcome view `index.html?…#!empty` that gets a
 * folder `index.html?…#/Users/me/app`.
 */
export function isSameDocumentUrl(a: string, b: string): boolean {
    const withoutFragment = (url: string): string => url.split('#')[0];
    return !!a && !!b && withoutFragment(a) === withoutFragment(b);
}
