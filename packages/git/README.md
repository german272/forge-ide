# @forge/git

GitService (backend, системный git CLI) и Git UI. Этап 5 — основа ([docs/stage5-design.md](../../docs/stage5-design.md)),
этап 6 — Log с графом, rewrite (cherry-pick, revert, reset, interactive rebase), конфликты и трёхпанельный merge, Stash, Shelf,
Annotate, File History и фасад `vscode.git` для плагинов ([docs/stage6-design.md](../../docs/stage6-design.md)).
Local History — отдельный пакет `packages/local-history`.

| Папка | Что |
| --- | --- |
| `src/common` | контракт `git-protocol.ts`, настройки `git-preferences.ts` и чистая логика: парсеры porcelain v2 / refs, слияние статуса, Myers line-diff, хунки и частичный патч, модель changelists |
| `src/node` | `GitService`: обнаружение репозиториев, очередь команд, статус + вотчер, fetch по расписанию, askpass, Console, коммит через временный индекс, ветки / push / pull, хранилище changelists |
| `src/browser/core`, `src/browser/commit` | модель статуса во фронтенде, цвета дерева, Commit tool window (Alt+0), выбор файлов и хунков |
| `src/browser/diff` | Diff-редактор (`forge-git:` ревизии, side-by-side / unified, чекбоксы хунков, F7), гуттер изменений с Rollback, Ctrl+Alt+Z |
| `src/browser/branches` | кнопка ветки в шапке и статус-баре, попап веток, Push-диалог, Pull / Update Project, Fetch, askpass-диалог, Git tool window (Alt+9) с Console |
| `src/electron-browser` | синяя точка на вкладке проекта (`dirtyGit`), id проекта для changelists |
| `src/common/git-advanced-protocol.ts` | контракт этапа 6 (`GitAdvancedServer`: Log, rewrite, конфликты, stash, shelf, blame, история файла) |
| `src/node/core/log`, `src/common/log`, `src/browser/log` | Log: `git log` порциями по 500, раскладка графа в backend, фильтры, детали коммита, действия |
| `src/node/core/rewrite`, `src/browser/rewrite` | cherry-pick, revert, reset, interactive rebase, continue / abort / skip |
| `src/node/core/merge`, `src/common/merge`, `src/browser/merge` | конфликты, diff3, диалог конфликтов, трёхпанельный merge |
| `src/node/core/stash`, `src/browser/stash` | git stash и Shelf (свои патчи в `~/.forge/projects/<id>/shelf/`), вкладки Stash и Shelf |
| `src/node/core/blame`, `src/browser/annotate` | Annotate в гуттере, File History (вкладка History) |
| `vscode-extension`, `src/browser/facade` | VS Code-расширение `vscode.git` (API v1) поверх нашего GitService — для GitLens и других плагинов |
