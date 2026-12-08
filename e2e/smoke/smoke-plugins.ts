/**
 * The 20 plugins of the stage 7 smoke test (docs/spec.md «Что должно работать из коробки»,
 * docs/stage7-design.md «Smoke-тест 20 плагинов и CI»), with the fixture files that exercise each one.
 */

export interface SmokePlugin {
    /** Canonical Open VSX id `namespace.name` (case as published). */
    readonly id: string;
    readonly name: string;
    /** Fixture files (relative to the fixture root) opened to trigger the plugin's language features. */
    readonly files: readonly string[];
    /** External tools its language server / debugger needs; activation must succeed without them. */
    readonly toolchain?: readonly string[];
    /**
     * A binary without which the plugin's own activate() rejects (also in VS Code). Missing on PATH, the failed
     * activation is reported as "degraded" instead of failing the run, unless FORGE_SMOKE_STRICT=1 (CI installs it).
     */
    readonly activationNeeds?: string;
}

export const SMOKE_PLUGINS: readonly SmokePlugin[] = [
    { id: 'PKief.material-icon-theme', name: 'Material Icon Theme', files: [] },
    { id: 'dbaeumer.vscode-eslint', name: 'ESLint', files: ['src/app.js', 'eslint.config.mjs'] },
    { id: 'esbenp.prettier-vscode', name: 'Prettier', files: ['src/app.ts', '.prettierrc.json'] },
    { id: 'Vue.volar', name: 'Vue', files: ['src/App.vue'] },
    { id: 'svelte.svelte-vscode', name: 'Svelte', files: ['src/Counter.svelte'] },
    { id: 'bradlc.vscode-tailwindcss', name: 'Tailwind CSS', files: ['tailwind.config.js', 'src/styles.css'] },
    { id: 'detachhead.basedpyright', name: 'basedpyright', files: ['python/main.py'], toolchain: ['python3'] },
    { id: 'golang.Go', name: 'Go', files: ['go/main.go', 'go/go.mod'], toolchain: ['go', 'gopls'], activationNeeds: 'go' },
    { id: 'rust-lang.rust-analyzer', name: 'rust-analyzer', files: ['rust/src/main.rs', 'rust/Cargo.toml'], toolchain: ['cargo', 'rustc'] },
    { id: 'bmewburn.vscode-intelephense-client', name: 'Intelephense', files: ['php/index.php'], toolchain: ['php'] },
    { id: 'redhat.vscode-yaml', name: 'YAML', files: ['config/app.yaml', 'docker-compose.yaml'] },
    { id: 'ms-azuretools.vscode-docker', name: 'Docker', files: ['Dockerfile', 'docker-compose.yaml'], toolchain: ['docker'] },
    { id: 'ms-vscode.js-debug', name: 'JavaScript Debugger', files: ['src/app.js'] },
    { id: 'ms-python.debugpy', name: 'Python Debugger', files: ['python/main.py'], toolchain: ['python3'] },
    { id: 'vadimcn.vscode-lldb', name: 'CodeLLDB', files: ['rust/src/main.rs'], toolchain: ['lldb'] },
    { id: 'eamodio.gitlens', name: 'GitLens', files: ['README.md'], toolchain: ['git'] },
    { id: 'EditorConfig.EditorConfig', name: 'EditorConfig', files: ['.editorconfig', 'src/app.ts'] },
    { id: 'usernamehw.errorlens', name: 'Error Lens', files: ['src/broken.ts'] },
    { id: 'Gruntfuggly.todo-tree', name: 'Todo Tree', files: ['src/todo.ts'] },
    { id: 'humao.rest-client', name: 'REST Client', files: ['api/requests.http'] }
];

/** Lower-case unversioned id, as Theia's plugin model and the profiler snapshot use. */
export function modelId(id: string): string {
    return id.toLowerCase();
}

/** Every fixture file the smoke test opens, in a stable order without duplicates. */
export function fixtureFilesToOpen(plugins: readonly SmokePlugin[] = SMOKE_PLUGINS): string[] {
    return [...new Set(plugins.flatMap(plugin => plugin.files))];
}

/** Every external tool any of the plugins may use (reported, not required). */
export function toolchainCommands(plugins: readonly SmokePlugin[] = SMOKE_PLUGINS): string[] {
    return [...new Set(plugins.flatMap(plugin => plugin.toolchain ?? []))].sort();
}
