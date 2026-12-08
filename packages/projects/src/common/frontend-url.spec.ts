import { expect } from 'chai';
import { isSameDocumentUrl } from './frontend-url.js';

describe('isSameDocumentUrl', () => {
    const base = 'file:///Applications/Forge%20IDE.app/Contents/Resources/app/lib/frontend/index.html?port=1&forgeProject=p1';

    it('a welcome view that gets a folder differs only by the fragment', () => {
        expect(isSameDocumentUrl(`${base}#!empty`, `${base}#/Users/me/SAT-Front`)).to.equal(true);
    });

    it('another query is another document', () => {
        expect(isSameDocumentUrl(`${base}#!empty`, `${base.replace('port=1', 'port=2')}#/Users/me/app`)).to.equal(false);
    });

    it('a space and its %20 are the same document (packaged app path)', () => {
        const raw = 'file:///Applications/Forge IDE.app/Contents/Resources/app/lib/frontend/index.html?port=1&forgeProject=p1';
        expect(isSameDocumentUrl(`${base}#!empty`, `${raw}#/Users/me/SAT-Front`)).to.equal(true);
        expect(isSameDocumentUrl(`${base}`, `${raw}#/Users/me/SAT-Front`)).to.equal(true);
    });

    it('an empty URL (a view that has not loaded yet) is never the same document', () => {
        expect(isSameDocumentUrl('', `${base}#/Users/me/app`)).to.equal(false);
    });
});
