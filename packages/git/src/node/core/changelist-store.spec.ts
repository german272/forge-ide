import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createChangelist, createChangelistsData } from '../../common/changelists.js';
import { ChangelistStore } from './changelist-store.js';

describe('git changelist store', () => {

    let home: string;
    before(() => {
        home = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-changelists-'));
    });
    after(() => fs.rmSync(home, { recursive: true, force: true }));

    it('writes atomically after a debounce and reads back validated data', async () => {
        const store = new ChangelistStore(home, 10);
        assert.strictEqual(await store.get('p1'), undefined);
        const { data } = createChangelist(createChangelistsData(), 'Feature');
        await store.save('p1', data);
        assert.deepStrictEqual(await store.get('p1'), data, 'served from memory before the write');
        await store.flush();
        const file = path.join(home, 'projects', 'p1', 'changelists.json');
        assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), data);
        assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ['changelists.json'], 'no temp files left');
        assert.deepStrictEqual(await new ChangelistStore(home).get('p1'), data);
    });

    it('ignores corrupt files, refuses invalid data, keeps ids inside the folder', async () => {
        const store = new ChangelistStore(home, 10);
        fs.mkdirSync(path.join(home, 'projects', 'bad'), { recursive: true });
        fs.writeFileSync(path.join(home, 'projects', 'bad', 'changelists.json'), '{nope');
        assert.strictEqual(await store.get('bad'), undefined);
        await assert.rejects(store.save('p2', { version: 1 } as never), /Invalid/);
        assert.ok(store.filePath('../../etc').startsWith(path.join(home, 'projects')));
        await store.save('p3', createChangelistsData());
        store.dispose();
        assert.ok(fs.existsSync(path.join(home, 'projects', 'p3', 'changelists.json')), 'dispose flushes synchronously');
    });
});
