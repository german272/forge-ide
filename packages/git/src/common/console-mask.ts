/**
 * Masks credentials in URLs before git command lines and output reach the Console:
 * "https://user:secret@host" → "https://user:***@host"; a lone token as the user name
 * ("https://ghp_xxx@host", or anything long) → "https://***@host". Pure.
 */
export function maskCredentials(text: string): string {
    return text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^\s/@]+)@/gi, (_match, scheme: string, userInfo: string) => {
        const colon = userInfo.indexOf(':');
        if (colon >= 0) {
            return `${scheme}${userInfo.substring(0, colon)}:***@`;
        }
        return looksLikeToken(userInfo) ? `${scheme}***@` : `${scheme}${userInfo}@`;
    });
}

function looksLikeToken(user: string): boolean {
    return user.length >= 20 || /^(gh[pousr]_|glpat-|x-access-token)/i.test(user);
}

/** Quotes a command line argument for display when it has spaces or quotes. */
export function displayArg(arg: string): string {
    return /^[A-Za-z0-9_@%+=:,./^~-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function displayCommandLine(args: readonly string[]): string {
    return maskCredentials(['git', ...args.map(displayArg)].join(' '));
}
