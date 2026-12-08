# Этап 5. Git: основа — архитектура

Дата: 2026-12-07. Разделы ТЗ: «Git» (GitService, Commit, Diff, Ветки, Остальное: Push/Pull), бюджет
«Обновление Git-статуса после сохранения ≤ 300 мс», «Техники» (ленивость, виртуализация, ничего тяжёлого в renderer).

## Главное

- Один пакет `packages/git` (как в «Структуре репозитория» ТЗ), внутри — четыре независимых модуля по папкам.
  Встроенный `vscode.git` не ставится (его нет в `theiaPlugins`), `@theia/scm` и `@theia/git` не подключены:
  весь Git — наш, через системный `git` CLI (spawn, porcelain v2).
- **Всё тяжёлое — в backend**: запуск git, парсинг, диффы для гуттера и частичного коммита, сканирование
  репозиториев, вотчер. Во фронтенд приходят готовые небольшие данные (статус, хунки, диапазоны строк).
- Backend один на окно и общий для всех проектов (этап 4): `GitService` держит репозитории с подсчётом ссылок,
  каждый фронтенд (вкладка проекта) получает события только своих репозиториев.
- Ядро логики отделено от Theia (CLAUDE.md: «git минимально зависит от Theia API»): `src/common` и
  `src/node/core` — чистый TypeScript + Node, адаптеры Theia — тонкие (`*-backend-module.ts`, `*-server.ts`).

```
┌──────────── фронтенд проекта (WebContentsView) ────────────┐        ┌──────────────── backend (один) ─────────────────┐
│ git-frontend-module      GitRepositories (модель статуса)   │  RPC   │ GitServerImpl (на соединение) ─┐                │
│   ├ дерево: rebind GitStatusSource (tree)                   │◄──────►│   askpass-запросы → свой клиент │                │
│   ├ синяя точка вкладки → ProjectService.setFlags(dirtyGit) │ /services/forge-git                     ▼                │
│   └ Commit tool window (Alt+0, ленивый чанк)                │        │ GitService (singleton): реестр репозиториев     │
│ diff-frontend-module                                         │        │   ├ GitRepositoryHandle: очередь, статус, вотчер │
│   ├ Diff-редактор (Monaco diff, ленивый чанк)               │        │   ├ FetchScheduler (раз в N мин)                │
│   └ гуттер изменений + Rollback                              │        │   ├ GitConsoleLog (кольцевой буфер)             │
│ branches-frontend-module                                     │        │   ├ AskpassServer (unix-сокет + скрипт)          │
│   ├ кнопка ветки в шапке + статус-бар                        │        │   ├ CommitRunner (временный индекс)             │
│   ├ попап веток, Push-диалог, Pull, Fetch (ленивые чанки)    │        │   └ ChangelistStore (~/.forge/projects/<id>/)    │
│   └ Git tool window (Alt+9): вкладка Console; askpass-диалог │        │ git CLI (spawn) · worker_threads для > 5 МБ     │
└──────────────────────────────────────────────────────────────┘        └──────────────────────────────────────────────────┘
```

Контракты, которые пишутся до кода и общие для всех модулей:

| Файл | Что |
| --- | --- |
| `src/common/git-protocol.ts` | RPC `GitServer` / `GitClient` и все DTO (статус, хунки, ветки, push/pull, Console, askpass, changelists) |
| `src/common/git-preferences.ts` | настройки `forge.git.*` (интервал fetch, pull merge/rebase, опции коммита, тумблеры diff) |
| `src/browser/git-frontend-api.ts` | DI-символы фронтенда: `GitRepositories`, `GitClientEvents`, `CommitSelection`, аргументы команд |
| `@forge/core` `ForgeGitCommands`, `ForgeGitContextKeys` | id команд (совпадают с `KeymapFutureCommands` в keymap: Ctrl+K, Ctrl+Alt+K, Ctrl+Shift+K, Ctrl+T, Ctrl+Shift+\`, Ctrl+Alt+Z, F7) |
| `@forge/core` `ForgeMeasure.GitStatusAfterSave` | замер бюджета «статус после сохранения ≤ 300 мс» |

## Backend: GitService (`src/node`)

**Обнаружение репозиториев.** `openProject(root)`: `git rev-parse --show-toplevel --git-dir` для корня (проект
может быть подпапкой репозитория), затем поиск вложенных `.git` (глубина ≤ 4, без `node_modules`, игнорируемых
и скрытых папок, в фоне) и `git submodule status`. Результат — `GitRepository[]` (`main` / `nested` / `submodule`).

**Очередь на репозиторий.** Читающие команды (`status`, `show`, `diff`, `for-each-ref`, `log`) идут параллельно
(до 4), пишущие (`commit`, `checkout`, `push`, `pull`, `fetch`, `branch …`, `restore`) — строго по одной, FIFO.
Пока идёт пишущая, пересчёт статуса откладывается и выполняется один раз после неё. Читающие команды запускаются
с `--no-optional-locks`, чтобы не мешать git в терминале пользователя. Ни одна команда не блокирует UI: всё
асинхронно, `spawn` без shell.

**Статус.** `git status --porcelain=v2 -z --branch --untracked-files=all --ignored=matching`
(+ `--show-stash` не нужен). Парсер — `src/common/status-parser.ts` (чистая функция, unit-тесты), даёт
`GitStatus` с веткой, ahead/behind, изменениями, игнорируемыми путями, операцией в процессе (по файлам в git dir).
Пересчёт:
- **вотчер** — `fs.watch(root, { recursive: true })` (на macOS это FSEvents, без новых зависимостей);
  в `.git` учитываются только `HEAD`, `index`, `refs/**`, `packed-refs`, `MERGE_HEAD`, `REBASE_*`, всё
  остальное в `.git` (в том числе `objects/`, `logs/`, `*.lock`) игнорируется; события внутри известных
  игнорируемых папок (`node_modules/` и т. п. из последнего статуса) отбрасываются. Debounce 300 мс (ТЗ).
  События только по файлам рабочей копии (≤ 100 путей) → **инкрементальный** статус `git status … -- <пути>`
  и слияние с последним полным (`mergeStatus`, чистая функция). `.git/index|HEAD|refs` → полный статус.
- **сохранение в редакторе** — фронтенд сразу (без debounce) зовёт `refresh(repo, [path])`: инкрементальный
  статус одного файла. Так «статус после сохранения» укладывается в 300 мс, хотя debounce вотчера — тоже 300 мс.
- Одинаковый результат не рассылается повторно (сравнение по содержимому), `generation` растёт с каждым новым.
- Изменений больше `MAX_STATUS_ENTRIES` (20 000) — список обрезается, `truncated: true`.

**Fetch.** `FetchScheduler`: `git fetch --all --prune` раз в `forge.git.autoFetchMinutes` (по умолчанию 10, 0 —
выключено) для каждого открытого репозитория с remote; первый — через минуту после открытия. Фоновый fetch не
спрашивает пароль (`GIT_TERMINAL_PROMPT=0`, askpass сразу отвечает отказом) и не шумит при ошибке
(только строка в Console). Время последнего fetch — наше или `mtime` `FETCH_HEAD`.

**Askpass.** При старте backend пишет во временную папку (0700) скрипт `askpass.sh` и `askpass-main.cjs`;
скрипт запускает `process.execPath` с `ELECTRON_RUN_AS_NODE=1`, тот подключается к unix-сокету `AskpassServer`
и передаёт prompt и одноразовый токен команды. Каждая сетевая команда получает `GIT_ASKPASS`, `SSH_ASKPASS`,
`SSH_ASKPASS_REQUIRE=force`, `GIT_TERMINAL_PROMPT=0` и свой токен. По токену backend знает, какой фронтенд начал
операцию, и шлёт ему `onAskpass`; ответ — `answerAskpass(id, value)`. Отмена → git получает пустой ответ и
падает, результат `cancelled: true`. Системный credential helper (osxkeychain) и SSH-агент работают как обычно:
мы не переопределяем конфиг git и **сами пароли не храним**.

**Console.** `GitConsoleLog`: каждая команда — запись (строка команды с замаскированными паролями в URL,
вывод stdout/stderr до 64 КБ на команду, код выхода, длительность), кольцевой буфер 1000 записей на backend.
Фоновые команды (статус, авто-fetch) пишутся одной строкой без вывода и помечаются `background`.
События `onConsoleEntry` / `onConsoleUpdate` уходят фронтендам, чьи проекты содержат репозиторий.

**Коммит, в том числе частичный** (`CommitRunner`). Всегда через временный индекс, чтобы коммитить ровно
выбранное и не трогать то, что пользователь сам застейджил в терминале:
1. `GIT_INDEX_FILE=<tmp>`; `git read-tree HEAD` (в пустом репозитории — `--empty`);
2. целые файлы — `git add -A -- <пути>` (удаления и новые файлы тоже; для переименований — оба пути);
3. частичные — бэкенд заново считает `git diff -U0 HEAD -- <путь>`, сверяет id хунков (позиция + хеш текста;
   не совпали → `staleHunks`, коммит не делается), собирает патч только из выбранных хунков с пересчитанными
   `newStart` (`buildPartialPatch`, чистая функция) и применяет `git apply --cached --unidiff-zero`;
4. `git commit -F <файл> [--amend] [--no-verify]` с тем же `GIT_INDEX_FILE`; упавший хук → `hookFailed` и вывод;
5. в настоящем индексе закоммиченные пути приводятся к новому HEAD: `git reset -q -- <пути>`.

**Остальное.** `showFile` (`git show <ref>:<path>`, для левой стороны diff), `getFileDiff` (хунки `-U0`),
`getLineChanges` (гуттер: построчный дифф текста редактора с HEAD — `src/common/line-diff.ts`, Myers, чистая
функция; HEAD-версия кешируется по `oid`; файлы > 5 МБ — в `worker_threads`), `rollback`
(`git restore --source=HEAD --staged --worktree`; новые файлы — `git rm --cached`, удаление по флагу), ветки
(`for-each-ref` с upstream и ahead/behind, Recent — из reflog HEAD), checkout / new / rename / delete / merge /
rebase, `getOutgoing` (`git log remote/branch..branch`, до 500), push (`--force-with-lease`, `--set-upstream`),
pull (`--no-rebase` / `--rebase`), fetch. Конфликты merge/rebase/pull возвращаются списком файлов (диалог
конфликтов — этап 6, пока уведомление).

**Changelists** хранятся в `~/.forge/projects/<projectId>/changelists.json` (`FORGE_HOME` переопределяет `~/.forge`,
как в этапе 4): списки с явно назначенными файлами (абсолютные пути), активный список, история 20 последних
сообщений коммита (Ctrl+M). Файл, не назначенный никуда, попадает в активный список. Модель и операции —
`src/common/changelists.ts` (чистые функции), запись — backend `ChangelistStore` (атомарно, debounce 500 мс).

## Фронтенд

### git-frontend-module (`src/browser/core`, `src/browser/commit`, `src/electron-browser`)

- `GitClientImpl` + `GitRepositoriesImpl`: после первой отрисовки (`onDidInitializeLayout` + idle) зовёт
  `openProject(корень workspace)`, держит статус по репозиториям, отдаёт события. Сохранение текстового документа
  (`onDidSaveTextDocument`) → `refreshFiles([uri])` и замер `ForgeMeasure.GitStatusAfterSave`.
- Дерево: `rebind(GitStatusSource)` пакета tree на адаптер `GitRepositories` (цвета файлов теперь из GitService;
  backend-раннер `tree` остаётся, но не используется — ничего не удаляем).
- Синяя точка вкладки проекта: `src/electron-browser/git-projects-bridge.ts` → `ProjectService.setFlags({ dirtyGit })`.
- **Commit tool window** (слева, Alt+0) заменяет SCM Theia (`ToolWindowContribution` c `override`); виджет — ленивый
  чанк, грузится при первом открытии. Виртуализированное дерево: changelists → папки (группировка по папкам,
  переключается) → файлы, чекбоксы (трёхсостояные на папках и списках), Unversioned Files отдельной группой,
  перетаскивание файлов между списками, контекстное меню (Show Diff, Rollback, Move to Changelist, New / Rename /
  Delete / Set Active Changelist, Add to VCS, Jump to Source). Двойной клик → `ForgeGitCommands.OPEN_DIFF`.
  Поле сообщения с историей (Ctrl+M), Amend (пустое сообщение заполняется сообщением HEAD), опции перед коммитом
  (Run Git hooks, Check TODO, Reformat code, Optimize imports — для открытых в редакторах файлов),
  кнопки Commit и Commit and Push… (Ctrl+K — открыть окно и фокус в сообщение, Ctrl+Enter — коммит;
  Ctrl+Alt+K — коммит и Push-диалог). Строка «3 из 4 файлов · 7 из 9 хунков». Ошибка хука — диалог с выводом.
- `CommitSelectionImpl`: что входит в коммит — по файлам и по хункам (частичный коммит). Новые изменения
  активного списка включены по умолчанию, других списков — нет (как в WebStorm: коммитится активный список).

### diff-frontend-module (`src/browser/diff`)

- Схема `forge-git:` — `ResourceResolver` для read-only ревизий (`showFile` в backend).
- `ForgeGitCommands.OPEN_DIFF` открывает Monaco diff-редактор в области редакторов (ленивый чанк): слева
  ревизия (по умолчанию HEAD, только чтение), справа рабочая копия (редактируется, сохраняется как обычный файл).
  Панель: Side-by-side / Unified (`renderSideBySide`), «Пробелы: учитывать / игнорировать»
  (`ignoreTrimWhitespace`), «Свернуть неизменённое» (`hideUnchangedRegions`), «изменение 2 из 3», F7 / Shift+F7,
  подсветка изменений внутри строки (Monaco). На каждом хунке — чекбокс «включить в коммит»
  (`CommitSelection`, хунки из `getFileDiff`) и кнопки «принять / откатить хунк». Контекст `forgeDiffFocus`.
  Файл > 5 МБ: дифф считается в backend-воркере, пока идёт расчёт — индикатор прогресса.
- **Гуттер изменений** в обычном редакторе: полосы added / modified / deleted из `getLineChanges` (текст
  редактора отправляется в backend с debounce 300 мс, только для файлов в репозитории). Клик по полосе —
  вставка под строкой со старым текстом, кнопками Rollback, «предыдущее / следующее», «Show Diff».
  Rollback хунка — правка модели Monaco (отменяется Ctrl+Z). Ctrl+Alt+Z — откат всего файла с подтверждением.
- Модуль грузит гуттер лениво при первом открытом редакторе файла из репозитория.

### branches-frontend-module (`src/browser/branches`)

- **Кнопка ветки в шапке** справа от вкладок проектов: `⎇ main ↑1 ↓2 ▾` активного проекта. `layout` получает
  необязательный провайдер `TitleBarBranchProvider` (как `RunConfigurationProvider`): аддитивная правка шапки, без
  зависимости layout → git. **Ветка в статус-баре** справа (после Ln/Col, кодировки и языка).
- **Попап веток** (Ctrl+Shift+\`, клик по кнопке или статус-бару; ленивый чанк; макет `docs/design/Popups.dc.html`):
  поиск, действия New Branch… / Checkout Tag or Revision…, группы Recent / Local / Remote с ahead/behind, справа
  от поиска кнопка Fetch, внизу «Fetch 2 мин назад · авто раз в 10 мин» и кнопка «Pull ↓N». Подменю ветки:
  Checkout, New Branch from…, Compare with current, Show diff with working tree, Rebase current onto, Merge into
  current, Pull, Push…, Rename…, Delete. При нескольких репозиториях — выбор репозитория сверху.
- **Push-диалог** (Ctrl+Shift+K): исходящие коммиты по веткам, выбор remote и целевой ветки (новая ветка
  помечается), Push и отдельная кнопка Force Push (with lease) с подтверждением.
- **Pull / Update Project** (Ctrl+T): режим merge или rebase из `forge.git.pullMode`, в Pull-диалоге можно сменить.
  Результат — уведомление (сколько коммитов пришло, конфликты — список файлов).
- **Askpass-диалог**: модальный, prompt из git/ssh, поле (скрытое для паролей и passphrase), OK / Cancel.
- **Git tool window** (снизу, Alt+9): вкладка Console (вкладка Log появится на этапе 6). Виртуализированный
  список: команда, время, вывод, код выхода; фоновые команды приглушены.

## Ленивость и старт

На старте грузятся только модель статуса, адаптер дерева, мост точки вкладки, провайдер кнопки ветки и
статус-бар (небольшие классы). `openProject` вызывается после первой отрисовки. Commit tool window, Diff,
попап веток, Push/Pull-диалоги, Console и гуттер — отдельные чанки (`import()`) при первом использовании.

## Замеры

- `ForgeMeasure.GitStatusAfterSave` — сохранение → новый статус файла применён во фронтенде и отрисован;
  бюджет 300 мс. Бенчмарк: фикстура-репозиторий во временной папке, правка + Cmd+S в редакторе.
- Остальные бюджеты (старт, память, переключение проектов) не должны ухудшиться больше чем на 10 %
  (`yarn perf:compare perf-results/stage5-before/latest.json perf-results/stage5-after/latest.json`).

## Тесты

- Unit (mocha): парсеры porcelain v2 / for-each-ref / reflog, слияние инкрементального статуса, Myers line-diff
  и диапазоны гуттера, сборка частичного патча, модель changelists, очередь (параллельные чтения, записи по одной),
  интеграционные — с настоящим `git` во временных репозиториях (коммит целиком, частичный, amend, хук, push в
  bare-репозиторий, pull, askpass через скрипт).
- E2E `e2e/stage5-git.e2e.ts`: фикстура-репозиторий + bare remote; цвет файла и синяя точка после правки;
  Commit tool window: чекбоксы, changelist, частичный коммит хунка из diff, amend, Commit and Push; Diff
  side-by-side ↔ unified; гуттер и Rollback; попап веток: новая ветка, checkout; Push-диалог; Pull;
  Console показывает команды; askpass-диалог на локальном HTTP-сервере с Basic-авторизацией
  (приложение запускается с `GIT_CONFIG_NOSYSTEM=1` и пустым глобальным конфигом, чтобы тестовые пароли не
  попали в связку ключей).

## Ограничения этапа 5 (осознанные)

- Log, трёхпанельный merge, диалог конфликтов, interactive rebase, Shelve/Stash, Annotate, File History,
  Local History, Git-фасад для плагинов — этап 6.
- Reformat code / Optimize imports перед коммитом работают только для файлов, открытых в редакторах
  (форматтер — языковой плагин в plugin host фронтенда).
