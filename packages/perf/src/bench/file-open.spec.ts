import { expect } from 'chai';
import { FILE_OPEN_BYTES, fileOpenFixtureContent } from './file-open.js';

describe('file open benchmark fixture', () => {
    it('is about 1 MB of TypeScript with the marker on the first line', () => {
        const content = fileOpenFixtureContent(2);
        const size = Buffer.byteLength(content);
        expect(size).to.be.at.least(FILE_OPEN_BYTES);
        expect(size).to.be.below(FILE_OPEN_BYTES + 200);
        expect(content.split('\n')[0]).to.equal('// forge-bench-open-marker-2');
        expect(content.split('\n')[1]).to.match(/^export const value0 = /);
    });
});
