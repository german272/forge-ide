import * as assert from 'assert';
import * as http from 'http';
import type { AddressInfo } from 'net';
import type {
    GitAskpassRequest, GitClient, GitConsoleEntry, GitConsoleUpdate, GitFetchInfo, GitRepository, GitStatus
} from '../common/git-protocol.js';
import { GitService } from './core/git-service.js';
import { cleanupTemps, commitAll, git, initRepo, setupGitTestEnv, tempDir, waitFor, writeFile } from './core/test-git-env.js';
import { GitServerImpl } from './git-server-impl.js';

class FakeClient implements GitClient {
    statuses: GitStatus[] = [];
    entries: GitConsoleEntry[] = [];
    updates: GitConsoleUpdate[] = [];
    asks: GitAskpassRequest[] = [];
    refs: string[] = [];
    fetchInfos: GitFetchInfo[] = [];
    answer: (request: GitAskpassRequest) => string | undefined = () => undefined;
    server: GitServerImpl | undefined;

    onDidChangeRepositories(_projectRoot: string, _repositories: readonly GitRepository[]): void { /* not used */ }
    onDidChangeStatus(status: GitStatus): void {
        this.statuses.push(status);
    }
    onDidChangeFetchInfo(info: GitFetchInfo): void {
        this.fetchInfos.push(info);
    }
    onDidChangeRefs(repo: string): void {
        this.refs.push(repo);
    }
    onConsoleEntry(entry: GitConsoleEntry): void {
        this.entries.push(entry);
    }
    onConsoleUpdate(update: GitConsoleUpdate): void {
        this.updates.push(update);
    }
    onAskpass(request: GitAskpassRequest): void {
        this.asks.push(request);
        // Answer asynchronously, like the dialog would.
        setTimeout(() => this.server?.answerAskpass(request.id, this.answer(request)), 5);
    }
}

/** An HTTP "git server" that always wants Basic credentials and never accepts them. */
function startAuthServer(): Promise<{ server: http.Server; url: string; authorizations: string[] }> {
    const authorizations: string[] = [];
    const server = http.createServer((request, response) => {
        if (request.headers.authorization) {
            authorizations.push(Buffer.from(request.headers.authorization.replace(/^Basic /, ''), 'base64').toString('utf8'));
        }
        response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="forge-test"' });
        response.end('nope');
    });
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
        const port = (server.address() as AddressInfo).port;
        resolve({ server, url: `http://127.0.0.1:${port}/repo.git`, authorizations });
    }));
}

describe('GitServerImpl (per connection)', function (): void {
    this.timeout(20_000);

    let service: GitService;
    before(() => setupGitTestEnv());
    beforeEach(() => {
        service = new GitService({ forgeHome: tempDir('forge-home-'), watch: false });
    });
    afterEach(() => service.dispose());
    after(() => cleanupTemps());

    const connect = (): { server: GitServerImpl; client: FakeClient } => {
        const client = new FakeClient();
        const server = new GitServerImpl(service, 3000);
        server.setClient(client);
        client.server = server;
        return { server, client };
    };

    it('forwards events only for repositories of its own projects and releases projects on close', async () => {
        const a = initRepo();
        const b = initRepo();
        const first = connect();
        const second = connect();
        await first.server.openProject(a);
        await second.server.openProject(b);
        writeFile(a, 'x.txt', 'x\n');
        await first.server.refresh(a, ['x.txt']);
        assert.ok(first.client.statuses.some(s => s.repo === a && s.changes.length === 1));
        assert.ok(!second.client.statuses.some(s => s.repo === a), 'no events of other projects');
        assert.ok(first.client.entries.every(e => e.repo === a));
        await assert.rejects(second.server.getStatus(a), /Not a repository of an open project/);

        first.server.dispose();
        await waitFor(() => !service.isOpen(a), 2000, 'project released');
        await assert.rejects(first.server.getStatus(a), /closed/);
        assert.ok(service.isOpen(b));
    });

    it('askpass round trip through git: answered, then cancelled', async () => {
        const auth = await startAuthServer();
        try {
            const root = initRepo();
            writeFile(root, 'a.txt', 'a\n');
            commitAll(root, 'init');
            git(root, 'remote', 'add', 'origin', auth.url);
            const { server, client } = connect();
            await server.openProject(root);

            client.answer = request => (request.prompt.startsWith('Username') ? 'alice' : 's3cret');
            const answered = await server.fetch(root);
            assert.strictEqual(answered.ok, false, 'the test server never accepts');
            assert.ok(!answered.cancelled);
            assert.deepStrictEqual(client.asks.map(a => [a.repo, a.prompt.split(' ')[0], a.secret]), [[root, 'Username', false], [root, 'Password', true]]);
            assert.ok(auth.authorizations.includes('alice:s3cret'), 'git sent the answered credentials');
            const fetchEntry = (await server.getConsole(root)).find(i => i.entry.commandLine === 'git fetch --all --prune');
            assert.ok(fetchEntry && !fetchEntry.output.includes('s3cret'));

            client.asks = [];
            client.answer = () => undefined;
            const cancelled = await server.fetch(root);
            assert.strictEqual(cancelled.ok, false);
            assert.strictEqual(cancelled.cancelled, true);
            assert.strictEqual(client.asks.length, 1);
            assert.ok(client.fetchInfos.some(i => i.running) && client.fetchInfos.some(i => !i.running));
        } finally {
            auth.server.close();
        }
    });
});
