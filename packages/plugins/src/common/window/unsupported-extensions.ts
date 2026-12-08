/**
 * Proprietary Microsoft extensions that are not on Open VSX and are licensed for Microsoft products only
 * (docs/spec.md «Плагины VS Code → Не поддерживается»). Searching for one of them in the Plugins window shows a
 * «Not available in Forge» card with the open alternative instead of an empty result.
 */

export interface OpenAlternative {
    /** Open VSX id when the alternative is a plugin: the card offers Install. */
    readonly id?: string;
    readonly name: string;
    readonly description: string;
    /** Home page (a CLI or a language server that is not a plugin). */
    readonly url?: string;
}

export interface UnsupportedExtension {
    /** Marketplace ids of the extension (lower-case). */
    readonly ids: readonly string[];
    readonly name: string;
    /** Other names people search for (lower-case). */
    readonly aliases: readonly string[];
    readonly reason: string;
    readonly alternatives: readonly OpenAlternative[];
}

const LICENSE = 'Its license allows it only in Microsoft products, and it is not published on Open VSX.';

export const UNSUPPORTED_EXTENSIONS: readonly UnsupportedExtension[] = [
    {
        ids: ['ms-python.vscode-pylance'],
        name: 'Pylance',
        aliases: ['pylance'],
        reason: LICENSE,
        alternatives: [
            { id: 'detachhead.basedpyright', name: 'basedpyright', description: 'Pyright fork with Pylance features: completions, inlay hints, semantic highlighting.' },
            { id: 'ms-python.python', name: 'Python', description: 'Python environments, run and debug (works with basedpyright as the language server).' }
        ]
    },
    {
        ids: ['ms-dotnettools.csdevkit'],
        name: 'C# Dev Kit',
        aliases: ['c# dev kit', 'csharp dev kit', 'csdevkit'],
        reason: LICENSE,
        alternatives: [
            { id: 'muhammad-sammy.csharp', name: 'C# (free OmniSharp build)', description: 'C# language support and the netcoredbg debugger, open source.' },
            { name: 'csharp-ls', description: 'Roslyn-based C# language server.', url: 'https://github.com/razzmatazz/csharp-language-server' }
        ]
    },
    {
        ids: ['ms-vscode-remote.remote-ssh', 'ms-vscode-remote.remote-ssh-edit'],
        name: 'Remote - SSH',
        aliases: ['remote ssh', 'remote-ssh'],
        reason: LICENSE,
        alternatives: [
            { id: 'jeanp413.open-remote-ssh', name: 'Open Remote - SSH', description: 'Open source Remote SSH for VS Code-compatible editors.' }
        ]
    },
    {
        ids: ['ms-vscode-remote.remote-containers'],
        name: 'Dev Containers',
        aliases: ['remote containers', 'remote - containers', 'remote-containers', 'dev containers', 'devcontainers'],
        reason: LICENSE,
        alternatives: [
            { name: 'Dev Containers CLI', description: 'Reference implementation of the Dev Containers spec: build and run devcontainer.json from the terminal.', url: 'https://github.com/devcontainers/cli' },
            { id: 'ms-azuretools.vscode-docker', name: 'Docker', description: 'Manage images and containers, Dockerfile and Compose language support.' }
        ]
    },
    {
        ids: ['ms-vsliveshare.vsliveshare'],
        name: 'Live Share',
        aliases: ['live share', 'liveshare', 'vsliveshare'],
        reason: LICENSE,
        alternatives: [
            { id: 'typefox.open-collaboration-tools', name: 'Open Collaboration Tools', description: 'Open source real-time collaborative editing.' }
        ]
    },
    {
        ids: ['github.copilot', 'github.copilot-chat'],
        name: 'GitHub Copilot',
        aliases: ['copilot', 'github copilot', 'copilot chat'],
        reason: LICENSE,
        alternatives: [
            { id: 'continue.continue', name: 'Continue', description: 'Open source AI code assistant: chat, autocomplete and edits with the model of your choice.' }
        ]
    }
];

function normalize(text: string): string {
    return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Unsupported extensions a search query refers to: the query is (or contains) one of their ids, or contains
 * their name / an alias, or a name / alias starts with the query (at least 4 characters, so «co» doesn't match
 * Copilot). Pure: the window calls it on every query.
 */
export function findUnsupportedExtensions(query: string, table: readonly UnsupportedExtension[] = UNSUPPORTED_EXTENSIONS): UnsupportedExtension[] {
    const text = normalize(query.replace(/@\S+/g, ''));
    if (text.length < 3) {
        return [];
    }
    return table.filter(entry => {
        if (entry.ids.some(id => text === id || text.includes(id))) {
            return true;
        }
        const names = [entry.name.toLowerCase(), ...entry.aliases];
        return names.some(name => text.includes(name) || (text.length >= 4 && name.startsWith(text)));
    });
}

/** The unsupported extension with this id, if any (an extensions.json recommendation, a drop). */
export function unsupportedExtensionById(id: string, table: readonly UnsupportedExtension[] = UNSUPPORTED_EXTENSIONS): UnsupportedExtension | undefined {
    const lower = id.toLowerCase();
    return table.find(entry => entry.ids.includes(lower));
}
