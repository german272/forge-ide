/**
 * Terminal links. Theia 1.77 already provides the xterm link plumbing (hover, Ctrl/Cmd+click) and
 * providers for `file://` URIs and git diff headers; we replace its path and URL providers:
 *
 * - paths are resolved against the session cwd (the shell reports it via OSC 7) instead of an RPC
 *   for the process cwd per hovered line (which returns nothing for Forge terminals that Theia's
 *   TerminalService does not know), `~` is expanded, positions come from `link-patterns.ts`;
 * - existence is checked lazily, only for lines xterm asks about (on hover), with a short cache;
 * - URLs accept any host / TLD / IP and drop trailing punctuation.
 */
import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { OpenerService, open } from '@theia/core/lib/browser/opener-service';
import URI from '@theia/core/lib/common/uri';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { EnvVariablesServer } from '@theia/core/lib/common/env-variables';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import type { TerminalWidget } from '@theia/terminal/lib/browser/base/terminal-widget';
import { TerminalLink, TerminalLinkProvider } from '@theia/terminal/lib/browser/terminal-link-provider';
import { FileDiffPostLinkProvider, FileDiffPreLinkProvider } from '@theia/terminal/lib/browser/terminal-file-link-provider';
import { TerminalWidgetImpl } from '@theia/terminal/lib/browser/terminal-widget-impl';
import { ForgeTerminalService } from '../terminal-service-api.js';
import { XtermFeatureContribution } from './xterm-feature-contribution.js';

type LinkPatterns = typeof import('../../common/link-patterns.js');
let linkPatterns: Promise<LinkPatterns> | undefined;
/** The patterns are only needed once the user hovers terminal output. */
function loadLinkPatterns(): Promise<LinkPatterns> {
    return linkPatterns ??= import('../../common/link-patterns.js');
}

/** Existence results are reused for this long (moving the mouse over a line asks again). */
const EXISTENCE_TTL_MS = 5000;
const EXISTENCE_CACHE_SIZE = 500;

/** Where relative paths printed by a terminal are resolved: the shell's cwd, then the workspace roots. */
@injectable()
export class TerminalCwdResolver {
    @inject(ForgeTerminalService) @optional() protected readonly service: ForgeTerminalService | undefined;
    @inject(XtermFeatureContribution) protected readonly features!: XtermFeatureContribution;
    @inject(WorkspaceService) protected readonly workspace!: WorkspaceService;
    @inject(EnvVariablesServer) protected readonly env!: EnvVariablesServer;

    protected homePromise: Promise<string | undefined> | undefined;

    /** Candidate base directories, most specific first (absolute file system paths). */
    async baseDirectories(terminal: TerminalWidget): Promise<string[]> {
        const result: string[] = [];
        const add = (path: string | undefined) => {
            if (path && !result.includes(path)) {
                result.push(path);
            }
        };
        const sessionId = this.service?.sessionOfWidget(terminal);
        add(sessionId !== undefined ? this.service?.getSession(sessionId)?.cwd : undefined);
        add(this.features.featuresOf(terminal)?.cwd);
        if (result.length === 0 && terminal instanceof TerminalWidgetImpl) {
            // Not a Forge session and no OSC 7: ask Theia (process cwd through the backend).
            try {
                const cwd = await terminal.cwd;
                add(cwd.scheme === 'file' && cwd.path.toString() ? FileUri.fsPath(cwd) : undefined);
            } catch {
                // terminal not started
            }
        }
        for (const root of this.workspace.tryGetRoots()) {
            add(root.resource.scheme === 'file' ? FileUri.fsPath(root.resource) : undefined);
        }
        return result;
    }

    home(): Promise<string | undefined> {
        return this.homePromise ??= this.env.getHomeDirUri()
            .then(uri => FileUri.fsPath(new URI(uri)))
            .catch(() => undefined);
    }
}

/** `path:line:col` & co. Replaces Theia's FileLinkProvider (and its LocalFileLinkProvider, bound to {@link NoLinkProvider}). */
@injectable()
export class ForgeFileLinkProvider implements TerminalLinkProvider {
    @inject(TerminalCwdResolver) protected readonly cwd!: TerminalCwdResolver;
    @inject(FileService) protected readonly files!: FileService;
    @inject(OpenerService) protected readonly openers!: OpenerService;

    protected readonly existence = new Map<string, { readonly isFile: boolean; readonly at: number }>();

    async provideLinks(line: string, terminal: TerminalWidget): Promise<TerminalLink[]> {
        const { findFileLinks, resolveLinkPath } = await loadLinkPatterns();
        const candidates = findFileLinks(line);
        if (candidates.length === 0) {
            return [];
        }
        const bases = await this.cwd.baseDirectories(terminal);
        const home = candidates.some(candidate => candidate.path.startsWith('~')) ? await this.cwd.home() : undefined;
        const links = await Promise.all(candidates.map(async candidate => {
            const uri = await this.firstExisting(candidate.path, bases, home, resolveLinkPath);
            if (!uri) {
                return undefined;
            }
            const position = candidate.line !== undefined
                ? { line: candidate.line - 1, character: (candidate.column ?? 1) - 1 }
                : undefined;
            const link: TerminalLink = {
                startIndex: candidate.start,
                length: candidate.length,
                handle: () => this.openFile(uri, position)
            };
            return link;
        }));
        return links.filter((link): link is TerminalLink => link !== undefined);
    }

    protected async firstExisting(
        path: string, bases: readonly string[], home: string | undefined, resolve: LinkPatterns['resolveLinkPath']
    ): Promise<URI | undefined> {
        const tried = new Set<string>();
        for (const base of bases.length > 0 ? bases : [undefined]) {
            const absolute = resolve(path, base, home);
            if (!absolute || tried.has(absolute)) {
                continue;
            }
            tried.add(absolute);
            const uri = FileUri.create(absolute);
            if (await this.isFile(uri)) {
                return uri;
            }
        }
        return undefined;
    }

    protected async isFile(uri: URI): Promise<boolean> {
        const key = uri.toString();
        const now = Date.now();
        const cached = this.existence.get(key);
        if (cached && now - cached.at < EXISTENCE_TTL_MS) {
            return cached.isFile;
        }
        let isFile = false;
        try {
            isFile = (await this.files.resolve(uri)).isFile;
        } catch {
            isFile = false;
        }
        if (this.existence.size >= EXISTENCE_CACHE_SIZE) {
            this.existence.clear();
        }
        this.existence.set(key, { isFile, at: now });
        return isFile;
    }

    protected async openFile(uri: URI, position: { line: number; character: number } | undefined): Promise<void> {
        const options = position ? { selection: { start: position, end: position } } : {};
        try {
            await open(this.openers, uri, options);
        } catch (error) {
            console.error(`Forge terminal: cannot open ${uri.toString()}`, error);
        }
    }
}

/** http(s) / ftp URLs and bare `localhost:port`, opened in the external browser. Replaces Theia's UrlLinkProvider. */
@injectable()
export class ForgeUrlLinkProvider implements TerminalLinkProvider {
    @inject(OpenerService) protected readonly openers!: OpenerService;

    async provideLinks(line: string): Promise<TerminalLink[]> {
        if (!line.includes('://') && !/localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]/.test(line)) {
            return [];
        }
        const { findUrlLinks } = await loadLinkPatterns();
        return findUrlLinks(line).map(candidate => ({
            startIndex: candidate.start,
            length: candidate.length,
            handle: async () => {
                try {
                    await open(this.openers, new URI(candidate.url));
                } catch (error) {
                    console.error(`Forge terminal: cannot open ${candidate.url}`, error);
                }
            }
        }));
    }
}

/** Takes the place of Theia's LocalFileLinkProvider (bare names are handled by {@link ForgeFileLinkProvider}). */
@injectable()
export class NoLinkProvider implements TerminalLinkProvider {
    async provideLinks(): Promise<TerminalLink[]> {
        return [];
    }
}

/** Theia's `--- a/path` provider, resolving against the session cwd. */
@injectable()
export class ForgeFileDiffPreLinkProvider extends FileDiffPreLinkProvider {
    @inject(TerminalCwdResolver) protected readonly cwdResolver!: TerminalCwdResolver;

    protected override async getCwd(terminal: TerminalWidget): Promise<URI> {
        return diffBase(this.cwdResolver, terminal, () => super.getCwd(terminal));
    }
}

/** Theia's `+++ b/path` provider, resolving against the session cwd. */
@injectable()
export class ForgeFileDiffPostLinkProvider extends FileDiffPostLinkProvider {
    @inject(TerminalCwdResolver) protected readonly cwdResolver!: TerminalCwdResolver;

    protected override async getCwd(terminal: TerminalWidget): Promise<URI> {
        return diffBase(this.cwdResolver, terminal, () => super.getCwd(terminal));
    }
}

async function diffBase(resolver: TerminalCwdResolver, terminal: TerminalWidget, fallback: () => Promise<URI>): Promise<URI> {
    const [base] = await resolver.baseDirectories(terminal);
    return base ? FileUri.create(base) : fallback();
}
