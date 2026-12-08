# Этап 6. Git: продвинутое — архитектура

Дата: 2026-12-07. Разделы ТЗ: «Git» (Log, Merge и конфликты, Остальное: Shelve / Stash / Annotate / Local History /
File History, фасад для плагинов), бюджет «Первые 500 коммитов в Log ≤ 300 мс», «Техники». Основа — этап 5
(`docs/stage5-design.md`): `GitService` на системном git CLI, очередь команд, RPC `/services/forge-git`.

## Главное

- Всё в `packages/git`, кроме Local History: по ТЗ она не зависит от Git и живёт в своём пакете
  `packages/local-history`. Каждая фича — своя папка в `src/node/core/<фича>` (backend), `src/common/<фича>`
  (чистая логика с unit-тестами) и `src/browser/<фича>` (свой `ContainerModule` в `theiaExtensions`).
- **Тяжёлое — в backend**: `git log` и раскладка графа, diff3 для merge, blame, история файла. Во фронтенд
  приходят готовые порции (500 коммитов + строки графа).
- Весь UI фич — ленивые чанки (`import()` при первом открытии). На старте добавляются только регистрации
  команд, вкладок Git tool window и пары маленьких слушателей.

## Контракт (пишется до кода)

| Файл | Что |
| --- | --- |
| `src/common/git-advanced-protocol.ts` | DTO и `GitAdvancedServer`: Log + граф, детали коммита, rewrite, конфликты и merge-модель, stash, shelf, blame, история файла. `GitServer extends GitAdvancedServer` — тот же RPC-прокси |
| `src/node/core/{log,rewrite,merge,stash,blame}/*-ops.ts`, `stash/shelf-store.ts` | классы фич; `GitService` создаёт их на репозиторий и делегирует, `GitServerImpl` проверяет, что репозиторий открыт этим соединением |
| `src/browser/git-frontend-api.ts` | аргументы команд (`GitShowInLogArgs`, `GitCommitActionArgs`, `GitMergeArgs`), `GitLogSelection`, id вкладок `GitToolWindowTabs` |
| `@forge/core` `ForgeGitCommands` (этап 6) | `SHOW_LOG`, действия над коммитом, `CONTINUE/ABORT/SKIP_OPERATION`, `SHOW_CONFLICTS`, `OPEN_MERGE`, `STASH`, `UNSTASH`, `SHELVE`, `TOGGLE_ANNOTATE`, `SHOW_FILE_HISTORY`… |
| `@forge/core` `ForgeLocalHistoryCommands`, `ForgeLocalHistorySnapshotter` | команды Local History и backend-хук «снапшот перед Git-операцией» без зависимости git → local-history |
| `@forge/core` `ForgeMeasure.GitLogFirstPage` | замер бюджета «первые 500 коммитов в Log ≤ 300 мс» |

Модули общаются только через эти символы и id команд. Например, Log не импортирует rewrite: пункт меню
«Cherry-pick» выполняет `ForgeGitCommands.CHERRY_PICK` с `GitCommitActionArgs`; без аргумента (из палитры F1)
команда берёт выделение Log из `GitLogSelection`.

```
 browser/log ──(команды)──► browser/rewrite      browser/annotate ──SHOW_LOG──► browser/log
     │ GitLogSelection            │ CONTINUE/ABORT                                   ▲
     ▼                            ▼                                                 │
 Git tool window (Alt+9): Log · Stash · Shelf · History · Console     browser/merge: статус → конфликты → диалог
                                  │ RPC /services/forge-git
 GitService ─► GitLogOps · GitRewriteOps · GitMergeOps · GitStashOps · GitShelfStore · GitBlameOps
     └─ beforeOperation(files, label) ─► ForgeLocalHistorySnapshotter (packages/local-history, если есть)
```

## Backend

**Log (`node/core/log`, `common/log`).** `git log -z --format=… --topo-order` (по умолчанию
`--branches --remotes --tags HEAD`), порциями по 500 через непрозрачный курсор; фильтры — автор, даты, пути,
текст (`--fixed-strings -i`), ветки, поиск по хешу. Граф раскладывается в backend (чистая функция в
`common/log/graph-layout.ts`): каждая строка — колонка узла и отрезки `top` / `bottom`, состояние полос
переносится между порциями в курсоре. Ветки и теги на коммитах — из `for-each-ref`. Детали коммита
(`--name-status` против первого родителя) и «в каких ветках есть» (`branch --contains`, `tag --contains`,
по 100) — отдельными вызовами: детали сразу, ветки по готовности.

**Rewrite (`node/core/rewrite`).** cherry-pick / revert (несколько коммитов, `-x` не ставится), reset
soft / mixed / hard / keep, continue / abort / skip текущей операции (по `status.operation`; merge →
`git commit --no-edit`). Interactive rebase — без редактора: `GIT_SEQUENCE_EDITOR` подставляет готовый
todo-файл, `reword` и сообщения squash-групп — через `exec git commit --amend -F <файл>` или `GIT_EDITOR`
со скриптом, `edit` останавливает rebase (`stopped: 'edit'`). Все команды с `GIT_EDITOR=true`, чтобы git
никогда не ждал редактор.

**Конфликты и merge (`node/core/merge`, `common/merge`).** Список конфликтов — из индекса (стадии 1/2/3:
кто удалил, кто добавил), метки сторон — по операции (`HEAD` ↔ `MERGE_HEAD`, при rebase стороны наоборот,
как в WebStorm). Merge-модель: содержимое стадий 1/2/3 и diff3-чанки (`common/merge/diff3.ts`, чистая
функция поверх Myers из `common/line-diff.ts`). Accept Yours / Theirs — `checkout --ours|--theirs` (или `rm`
для удалённой стороны) + `add`; результат трёхпанельного merge записывается и помечается решённым.

**Stash и Shelf (`node/core/stash`).** Stash — `git stash list/push/apply/pop/drop/clear/branch`, изменения
стеша — `stash^1..stash` плюс неотслеживаемые из `stash^3`. Shelf — свой формат поверх patch-файлов:
`~/.forge/projects/<projectId>/shelf/<id>/shelf.json` + `changes.patch` (`git diff --binary HEAD`,
неотслеживаемые файлы — как новые), применение `git apply --3way`, Rollback после shelve по желанию.

**Annotate и File History (`node/core/blame`).** `git blame --porcelain` (с `--contents -` для несохранённого
текста), ответ компактный: список коммитов и индекс коммита на каждую строку. История файла —
`git log --follow --name-status` порциями по 500.

**Local History (`packages/local-history`, backend).** Снапшоты в `~/.forge/local-history/` (FORGE_HOME
переопределяет): содержимое по хешу (дедупликация) + журнал ревизий по файлу. Снапшот при каждом сохранении
(фронтенд сообщает путь, backend читает файл с диска) и перед Git-операциями: `GitService.beforeOperation`
передаёт изменённые файлы из последнего статуса через `ForgeLocalHistorySnapshotter` (не дольше 2 с, ошибки
не роняют операцию). Чистка: старше 7 дней и сверх 500 МБ — самые старые, в фоне после старта и раз в час.

**Закрытые пробелы этапа 5.** Pull с `--autostash`; проект без репозитория следит за появлением `.git`
(`git init` в терминале) и публикует репозитории заново; при конфликтах — диалог конфликтов вместо одного
уведомления.

## Фронтенд

- **Log** (`browser/log`): вкладка «Log» Git tool window (первая, Alt+9). Слева граф (canvas на видимые
  строки), колонки «сообщение + ветки/теги, автор, дата, хеш», виртуализированный список, подгрузка следующих
  500 при прокрутке. Сверху фильтры: ветка, автор, дата, путь, текст / хеш. Справа детали: файлы коммита
  (двойной клик → diff родитель ↔ коммит), полное сообщение, ветки и теги. Контекстное меню: Checkout,
  New Branch…, New Tag…, Cherry-pick, Revert, Reset Current Branch to Here…, Interactive Rebase from Here…,
  Compare with Local, Copy Revision Number. Перезагрузка по `onDidChangeRefs`.
- **Rewrite** (`browser/rewrite`): команды действий над коммитом, диалог Reset (soft/mixed/hard/keep,
  hard — с подтверждением), диалог Interactive rebase (таблица коммитов, действие на строку, перетаскивание,
  редактирование сообщения для reword/squash), полоса «Rebasing… Continue / Skip / Abort» над Commit tool
  window, пока идёт операция.
- **Merge** (`browser/merge`): диалог конфликтов (файлы, Accept Yours / Accept Theirs / Merge…), открывается
  сам, когда в статусе появились конфликты; трёхпанельный merge в области редакторов — слева yours, в центре
  результат (редактируемый), справа theirs; стрелки переноса хунков с обеих сторон, «Apply All Non-Conflicting»,
  навигация по конфликтам, конфликтующие хунки красные, неконфликтные — синие / зелёные (токены темы).
- **Stash / Shelf** (`browser/stash`): вкладки «Stash» и «Shelf» Git tool window: список, изменённые файлы,
  diff, Apply / Pop / Drop / Clear, Unshelve / Delete / Rename; диалоги Stash Changes и Shelve Changes;
  «Shelve Changes…» в контекстном меню Commit tool window.
- **Annotate / File History** (`browser/annotate`): блок автора и даты в гуттере (toggle, контекстное меню
  гуттера и палитра), цвет по возрасту; клик → коммит в Log (`SHOW_LOG`). Вкладка «History» Git tool window:
  история текущего файла, двойной клик → diff с предыдущей ревизией.
- **Local History** (`packages/local-history`): Show History файла (список ревизий с метками, diff ревизии с
  текущим текстом, Revert), Put Label.

## Git-фасад для плагинов

Встроенный `vscode.git` выключен (не ставится). Вместо него — наше VS Code-расширение с id `vscode.git`
(`packages/git/vscode-extension`, собирается в `plugins/`), которое отдаёт API `getAPI(1)` (`git.path`,
репозитории, `state` с HEAD / refs / remotes / изменениями, `onDidOpenRepository`, `onDidChange`, базовые
операции). Состояние приходит из нашего `GitRepositories` через команды фронтенда
(`browser/facade`), операции записи — тоже через них, чтобы шли через нашу очередь и Console. GitLens
(`eamodio.gitlens` из Open VSX, встроенный в `theiaPlugins` с согласия пользователя) находит его через
`extensions.getExtension('vscode.git')`.

Сборка: `yarn build:facade` (`node packages/git/vscode-extension/build.mjs`, входит в `yarn build` и
`yarn build:dev`) — проверка типов, бандл esbuild в `plugins/vscode.git/dist/extension.cjs` (CommonJS, `vscode`
внешний), рядом `package.json`. Общая логика API (`src/common/facade`) покрыта unit-тестами вместе с пакетом.
`theia download:plugins` эту папку не трогает: id нет в `theiaPlugins`. Палитра: «Git Facade: Show Repositories»
— репозитории, путь к git и сколько раз плагины запросили API.

В настройках по умолчанию приложения (`applications/electron/package.json`) — `gitlens.advanced.skipOnboarding:
true`: иначе на первом запуске GitLens открывает вкладку Welcome и свои панели и забирает фокус (так ломался
e2e `openvsx`: палитра закрывалась).

## Известные пробелы

- **Diff-просмотрщик файлов > 5 МБ** считает дифф в web worker Monaco (вне главного потока renderer, с
  индикатором «Computing diff…»), а не в backend-воркере. Гуттер изменений для таких файлов уже считается в
  backend (`worker_threads`, `computeLineChangesInWorker`). Чтобы перенести в backend и просмотрщик, нужен свой
  `IDocumentDiffProvider`, но публичная опция `diffAlgorithm` в Monaco Theia 1.77 принимает только
  `'legacy' | 'advanced'`, а обходной путь — правка внутренностей Monaco, что запрещено правилами.
- Log: нет перетаскиваемого разделителя между списком и деталями; при выделении нескольких коммитов детали
  показывают только их число; граф рисует не больше 24 линий.
- Merge: Undo в результате не возвращает состояние хунков (стрелки); конфликты modify/delete — только через
  Accept Yours / Theirs в диалоге.

## Замеры

`ForgeMeasure.GitLogFirstPage`: вкладка Log запросила первую порцию → 500 коммитов с графом в списке и
отрисованы. Бенчмарк — `packages/perf/src/bench/git-log.ts` (фикстура на 2 000 коммитов с ветками).
По решению пользователя perf-прогоны (quick и полный) этапа 6 не делаются: всё меряется на этапе 7.

## Тесты

Unit: раскладка графа, парсеры log / blame / stash / конфликтов, diff3, todo-файл rebase, хранилище shelf и
Local History (с настоящим git во временных репозиториях). E2E `e2e/stage6-git.e2e.ts`: Log (граф, фильтр,
детали, действия через F1), конфликт merge → диалог → трёхпанельный merge, interactive rebase, cherry-pick,
revert, reset, stash / shelve, annotate, file history, local history, фасад `vscode.git` и GitLens.
