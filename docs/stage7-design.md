# Этап 7. Плагины и полировка — архитектура

Дата: 2026-12-08. Разделы ТЗ: «Плагины VS Code» (что работает из коробки, встраивание, управление, совместимость),
«Производительность» (все бюджеты), «Мультипроектность» (свой plugin host на проект), «Горячие клавиши» (выбор
раскладки при первом запуске), «Архитектура» (автообновление в Electron main), «Платформы» (только macOS).

Пункты приёмки:

1. Окно Plugins, включение плагинов на проект, Plugin Profiler.
2. Smoke-тест 20 плагинов в CI зелёный.
3. Инсталляторы, автообновление, выбор раскладки при первом запуске.
4. Все бюджеты из «Производительности» выполняются на эталонной машине.

## Решения пользователя (2026-12-08)

| Вопрос | Решение |
| --- | --- |
| Инсталляторы | `electron-builder` 26.18.0 — devDependency `applications/electron` (~91 МБ в node_modules, в приложение не попадает) |
| Автообновление | Своё, без зависимостей: фид, загрузка zip, sha512, `codesign --verify`, замена `.app` при перезапуске |
| Источник обновлений | Жёстко GitHub Releases. Репозиторий `owner/name` — в `applications/electron/package.json` → `forge.updates.github` (пока пусто: обновления выключены, пока репозиторий не создан). Ничего не публикуем |
| CI | Основной — локальный `yarn ci`. Приватный репозиторий `german272/forge-ide` (2026-12-08); `ci.yml` и `release.yml` запускаются только вручную (раннеры macOS долго в очереди) |
| Подпись | Ad-hoc, без нотаризации. Конфиг Developer ID + нотаризации готов и включается переменными окружения (`CSC_NAME`, `APPLE_API_KEY`…) |
| Smoke 20 плагинов | Ровно список из ТЗ (ниже) |

## Пакеты и владельцы

| Пакет / папка | Что |
| --- | --- |
| `packages/plugins` `window/` | Окно Plugins (Marketplace · Installed), установка / обновление / удаление, вкл/выкл глобально и на проект, `.vsix` перетаскиванием, рекомендации `.vscode/extensions.json`, замены проприетарных MS-плагинов, версия VS Code API в About, предупреждение о более новом `engines.vscode` |
| `packages/plugins` `runtime/`, `plugin-host/` | Включение на проект (фильтр до старта plugin host), Plugin Profiler (хук в plugin host + backend + вид) |
| `packages/updater` | Автообновление: Electron main (проверка, загрузка, проверка, замена бандла), фронтенд (статус-бар, уведомления, «Check for Updates…») |
| `packages/first-run` | Диалог первого запуска: раскладка WebStorm / VS Code и тема Forge Dark / Light |
| `packages/installer` + `applications/electron/electron-builder.yml` | Упаковка `.dmg` + `.zip` (arm64, x64), ad-hoc подпись, `latest-mac.yml`; рантайм упакованного приложения (папка встроенных плагинов, пути) |
| `packages/startup` | Скорость старта и память: кэш PATH вместо синхронного `zsh -ilc` на старте, V8 compile cache, ключи процессов |
| `e2e/smoke`, `scripts/ci.sh`, `.github/workflows` | Smoke-тест 20 плагинов, локальный CI, workflow-файлы |

Общие id — в `@forge/core`: `ForgePluginCommands`, `ForgeUpdateCommands`, `ForgeFirstRunCommands`,
`forgeHomeDir`, `FIRST_RUN_MARKER_FILE`, `forgeProjectIdFromSearch` (`packages/core/src/common/forge-home.ts`).

## Plugins

### Окно Plugins (`browser/window`)

- Виджет в области редакторов (одна вкладка «Plugins» на проект). Открывается `forge.plugins.open`
  (Find Action «Plugins», меню приложения «Settings → Plugins…», кнопка «Plugins» на панели вкладки Settings —
  `TabBarToolbarContribution` для виджета настроек Theia). Ctrl+Alt+S по-прежнему открывает Settings.
- Вкладки **Marketplace** (Open VSX, поиск через `VSXExtensionsModel` / `OVSXClient` из `@theia/vsx-registry`)
  и **Installed** (встроенные + установленные, группы «Enabled», «Disabled», «Disabled for this project»,
  «Recommended»). Список виртуализирован. Карточка справа: описание, версия, издатель, README (лениво),
  кнопки Install / Update / Uninstall, Disable / Enable (глобально — Theia `PluginServer.disablePlugin`),
  Disable for This Project / Enable for This Project (через `PluginProjectEnablement`), время активации
  из профайлера.
- `.vsix` перетаскиванием в окно (любое место окна) и `forge.plugins.installVsix [path]` → Theia
  `PluginServer.install('local-file:<path>')`.
- Рекомендации: при открытии проекта читается `.vscode/extensions.json` (`recommendations`,
  `unwantedRecommendations`, JSONC); не установленные — уведомление «This project recommends N plugins»
  → `forge.plugins.showRecommendations`.
- Совместимость: `engines.vscode` плагина сравнивается с версией API Theia (`VSCODE_DEFAULT_API_VERSION`);
  новее — установка с предупреждением (диалог «Install Anyway»), значок на карточке. Версия API —
  в About (rebind `AboutDialog`) вместе с версией Forge / Theia / Electron.
- Проприетарные MS-расширения (Pylance, C# Dev Kit, Remote-SSH, Remote Containers, Live Share, Copilot):
  поиск по их имени или id показывает карточку «Not available in Forge» с открытой заменой (basedpyright,
  C# от Open VSX / csharp-ls, Open Remote - SSH, Dev Containers CLI…), таблица — чистая функция с тестами.

### Включение на проект (`runtime/`)

Глобальное вкл/выкл — штатное Theia (настройка пользователя `installedPlugins.disabledPlugins`). Поверх —
проектное выключение: `<FORGE_HOME>/projects/<projectId>/plugins.json` = `{ "disabled": [...] }`
(`common/enablement-protocol.ts`, backend `PluginEnablementServer`). Фронтенд проекта (rebind
`HostedPluginSupport`) в `beforeSyncPlugins` загружает список и в `acceptPlugin` отбрасывает выключенные — их
код не грузится в plugin host этого проекта, вклады (команды, языки, вьюхи) не появляются. Изменение
применяется после перезагрузки view проекта (как «Reload Required» в VS Code): `PluginProjectEnablement.reloadProject()`.
Плагин, выключенный глобально, включить только для проекта нельзя (известный пробел).

### Plugin Profiler (`runtime/`, `plugin-host/`)

```
plugin host (Node, на проект) ── NODE_OPTIONS=--require lib/backend/forge-plugin-profiler-hook.cjs
  хук: Module._load главного модуля плагина → время require; Proxy на exports.activate → время activate,
       CPU (process.cpuUsage), прирост кучи; inspector.Session → сэмплирующий CPU-профиль по запросу;
       Unix-сокет к backend, токен соединения из env
backend: PluginHostEnvironmentVariable (на соединение) кладёт NODE_OPTIONS и токен; PluginProfilerServer
         (`/services/forge-plugin-profiler`) отдаёт снимок своего plugin host и его память (footprint по pid)
frontend: вид «Plugin Profiler» (палитра, Find Action, ссылка из окна Plugins): таблица плагинов
          (время загрузки и активации, CPU, память, состояние, ошибка), «Record CPU Profile (10 s)»,
          «Disable for This Project» в строке. ForgePluginCommands.PROFILER_SNAPSHOT — снимок для тестов.
```

Хук не меняет поведение plugin host: ошибки внутри хука глотаются, `NODE_OPTIONS` удаляется из
`process.env` хука, чтобы не попасть в дочерние процессы плагинов (языковые серверы). Память на плагин в
общем процессе точно не делится — показываем прирост кучи на активации и память всего plugin host.

## Автообновление (`packages/updater`)

Electron main, один на приложение; фронтенды подключаются по Electron IPC (`common/update-protocol.ts`).

1. Проверка через 30 с после старта и раз в 4 часа (`forge.update.checkAutomatically`, по умолчанию true)
   и по «Check for Updates…»: `GET https://api.github.com/repos/<owner>/<name>/releases/latest`
   (`FORGE_UPDATE_API_BASE` подменяет хост в тестах), ассет `latest-mac.yml` → версия, файлы, sha512.
2. Новее текущей (semver, своя функция) → уведомление «Forge IDE X is available» + Download.
3. Загрузка `Forge-IDE-<v>-mac-<arch>.zip` во временную папку с прогрессом в статус-баре, sha512
   (base64, как пишет electron-builder), распаковка `ditto -x -k`, `codesign --verify --deep --strict`.
4. «Restart to Update»: отсоединённый shell-скрипт ждёт выхода процесса, переносит старый `.app` во
   временную папку, ставит новый на его место (`mv` в пределах тома), снимает `com.apple.quarantine`,
   запускает `open -n`. Неупакованное приложение (`yarn start`) — только проверка и загрузка, замена
   запрещена (сообщение).

Ad-hoc подпись: Gatekeeper не трогает файлы, скачанные самим приложением без карантина, поэтому
обновление ставится без нотаризации.

## Выбор раскладки при первом запуске (`packages/first-run`)

Нет `<FORGE_HOME>/first-run.json` → первый view проекта, успевший `claim()`, показывает модальный диалог:
раскладка (WebStorm — по умолчанию / VS Code: пишет `forge.keymap`) и тема (Forge Dark / Light:
`workbench.colorTheme`), применяется сразу. Закрытие = значения по умолчанию. Повторно —
`forge.firstRun.show`. Лаунчер тестов (`launchForge`) пишет маркер сам, если не `firstRun: true`.

## Инсталляторы (`electron-builder`, `packages/installer`)

- `applications/electron/electron-builder.yml`: `mac.target` dmg + zip, `arch` arm64 + x64, `identity: '-'`
  (ad-hoc; `CSC_NAME` переключает на Developer ID, `afterSign` нотаризует, если заданы `APPLE_*`),
  `hardenedRuntime` + entitlements (JIT, unsigned memory для V8), `publish: github` (`--publish never`
  локально; `latest-mac.yml` для апдейтера), имена `Forge-IDE-${version}-mac-${arch}.${ext}`.
- В бандл: `lib/`, `src-gen/`, нативные модули и `plugins/` (встроенные VS Code-плагины, `extraResources`).
  `packages/installer` (electron-main) в упакованном приложении задаёт `THEIA_DEFAULT_PLUGINS` на
  `Resources/plugins`, если не задано.
- `yarn package:mac [--arch arm64|x64|universal-не-нужен] [--version X]` → `dist/`. e2e упакованного
  приложения (`yarn e2e:packaged`): запуск из `dist/mac-arm64/Forge IDE.app`, интерактив, плагины, и полный
  цикл обновления 0.0.1 → 0.0.2 с локального фейкового GitHub API.

## Smoke-тест 20 плагинов и CI

Список (ТЗ, «Что должно работать из коробки»; встроенные TypeScript и темы проверяются отдельно):
Material Icon Theme (`PKief.material-icon-theme`), ESLint (`dbaeumer.vscode-eslint`), Prettier
(`esbenp.prettier-vscode`), Vue (`Vue.volar`), Svelte (`svelte.svelte-vscode`), Tailwind CSS
(`bradlc.vscode-tailwindcss`), basedpyright (`detachhead.basedpyright`), Go (`golang.Go`), rust-analyzer
(`rust-lang.rust-analyzer`), Intelephense (`bmewburn.vscode-intelephense-client`), YAML (`redhat.vscode-yaml`),
Docker (`ms-azuretools.vscode-docker`), js-debug (`ms-vscode.js-debug`), debugpy (`ms-python.debugpy`),
CodeLLDB (`vadimcn.vscode-lldb`), GitLens (`eamodio.gitlens`), EditorConfig (`EditorConfig.EditorConfig`),
Error Lens (`usernamehw.errorlens`), Todo Tree (`Gruntfuggly.todo-tree`), REST Client (`humao.rest-client`).

`e2e/smoke/plugins-smoke.e2e.ts` (`yarn smoke:plugins`): `.vsix` (darwin-arm64 / universal) скачиваются из
Open VSX в кэш `~/.cache/forge-ide/smoke-plugins` (повторно — без сети), ставятся через
`forge.plugins.installVsix`, затем `forge.plugins.activate` для каждого и открытие файлов фикстуры
(`.vue`, `.svelte`, `.py`, `.go`, `.rs`, `.php`, `.yaml`, `Dockerfile`, `.http`, `.editorconfig`…).
Зелёный = у всех 20 в `forge.plugins.profilerSnapshot` состояние `activated` без ошибки и нет крэша plugin host.

`yarn ci` (`scripts/ci.sh`): build → test → e2e → smoke → `perf:quick` + `perf:compare` с
`docs/perf-baseline.json`. `.github/workflows/ci.yml` (macos-latest, то же) и `release.yml` (`package:mac` → GitHub Release) запускаются
только вручную: Actions → Run workflow; для релиза ref — тег `v<версия>`.

## Производительность

Один полный проход по всем бюджетам при приёмке (`yarn perf --workspace ~/petProjects/bench-vscode --runs 5`,
bare и plugins, включая `gitLogFirstPageMs`). Известные невыполненные бюджеты:

- **Холодный старт** ~1,8 с при бюджете 1,5 с. Найдено: первым делом electron-main синхронно запускает
  `zsh -ilc env` (`fix-path` Theia) — 0,43–0,58 с блокировки main до всего остального. План
  (`packages/startup`): алиас `fix-path` в `esbuild.mjs` на модуль с кэшем PATH в `<FORGE_HOME>/shell-env.json`
  и фоновым обновлением; V8 compile cache для main / backend / plugin host; ленивее backend.
- **Память «окно + 1 проект»** ~515 МБ при 400 МБ. Невидимый режим бенчмарка добавляет к GPU-процессу
  ~60 МБ; разбор по процессам и кандидаты (network service в процессе, лимиты кучи, отключение неиспользуемых
  вкладов Theia) — в `packages/startup`, итог — раздел «Этап 7» в `docs/perf-baseline.md`.

## Тесты

Unit: таблица замен MS-плагинов, сравнение `engines.vscode`, разбор `extensions.json` (JSONC), хранилище
проектного вкл/выкл, атрибуция CPU-профиля по папкам плагинов, semver и разбор `latest-mac.yml`, sha512,
план замены бандла, маркер первого запуска, кэш PATH.
E2E: `e2e/stage7-plugins.e2e.ts` (окно, установка `.vsix` из фикстуры без сети, выключение на проект,
профайлер), `e2e/stage7-first-run.e2e.ts`, `e2e/stage7-updater.e2e.ts` (фейковый GitHub API, загрузка и
проверка), `e2e/smoke/plugins-smoke.e2e.ts` (сеть), `e2e/packaged/*.e2e.ts` (нужен `yarn package:mac`).
`yarn e2e` не запускает `smoke` и `packaged` (их запускают `yarn smoke:plugins`, `yarn e2e:packaged`, `yarn ci`).

## Известные пробелы

- **Обновления выключены**, пока в `applications/electron/package.json` → `forge.updates.github` не указан
  `owner/repo` (или `FORGE_UPDATE_REPOSITORY`). Цикл «скачать → проверить → заменить → перезапустить» проверен
  на собранном приложении с фейковым GitHub API (`e2e/packaged/update-cycle.e2e.ts`), но не на настоящем релизе.
- **Подпись ad-hoc, без нотаризации**: при первом открытии скачанного `.dmg` Gatekeeper просит «Открыть всё
  равно» (правый клик → Открыть). Developer ID и нотаризация включаются переменными окружения в CI.
- **Прокси** не учитываются ни апдейтером, ни скачиванием smoke-плагинов.
- **x64-сборка** проверена только сборкой и запуском под Rosetta, не на Intel-маке.
- **golang.Go** в smoke — «degraded»: без установленного `go` плагин активируется, но инструменты не работают.
- **Плагин, выключенный глобально**, нельзя включить только для одного проекта (наоборот — можно).
- **Plugin Profiler** не профилирует ESM-плагины (например, Prettier 11+): время активации видно, CPU-профиль — нет.
- **Обновление, удаление, выключение плагина** вступают в силу после перезагрузки проекта (баннер предлагает её).
- **Drag-and-drop `.vsix`** покрыт только unit-логикой, без e2e.
- **Пересборка при запущенном приложении** раньше «отравляла» `spawn-helper` (macOS кэширует подпись по inode и
  убивает SIGKILL после перезаписи на месте) — все шеллы умирали при старте, терминал перезапускался в цикле и окно
  моргало. Исправлено: `scripts/ensure-natives.mjs` всегда заменяет нативные файлы через новый inode, а
  терминал останавливает автоперезапуск, если шеллы умирают подряд (`CrashLoopGuard`).
