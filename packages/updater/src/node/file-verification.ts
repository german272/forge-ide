import { createHash } from 'crypto';
import { createReadStream, promises as fs } from 'fs';

export class UpdateVerificationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'UpdateVerificationError';
    }
}

/** Base64 SHA-512 of a file, as electron-builder writes it into latest-mac.yml. */
export function sha512Base64(file: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const hash = createHash('sha512');
        const stream = createReadStream(file);
        stream.on('error', reject);
        stream.on('data', chunk => hash.update(chunk));
        stream.on('end', () => resolve(hash.digest('base64')));
    });
}

/** Normalizes a base64 digest (feeds may drop padding or use the URL-safe alphabet). */
function normalizeBase64(value: string): string {
    const standard = value.trim().replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
    return standard;
}

/** Throws UpdateVerificationError when the size or the SHA-512 doesn't match. */
export async function verifyDownloadedFile(file: string, expected: { readonly sha512: string; readonly size?: number }): Promise<void> {
    const stat = await fs.stat(file);
    if (expected.size !== undefined && stat.size !== expected.size) {
        throw new UpdateVerificationError(`size mismatch: expected ${expected.size} bytes, got ${stat.size}`);
    }
    const actual = await sha512Base64(file);
    if (normalizeBase64(actual) !== normalizeBase64(expected.sha512)) {
        throw new UpdateVerificationError('SHA-512 checksum mismatch');
    }
}
