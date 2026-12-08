# @forge/terminal

Терминалы (этап 3): терминальная полоса слева от статус-бара, панель терминала, скрипты проекта,
тёплые оболочки, shell integration, восстановление после перезапуска. Раздел ТЗ: «Терминалы».

- `src/common/` — чистая логика без Theia, с unit-тестами: модель вкладок и сплитов (`terminal-model`,
  `split-layout`), автоимена, сохранение/восстановление, состояние панели (Esc, автоскрытие), парсер
  OSC 133/633/7, поиск скриптов (package.json, Makefile, .vscode/tasks.json, composer.json, Cargo.toml,
  deno.json, justfile), профили оболочек, шаблоны ссылок и ошибок, метки команд.
  Контракты: `terminal-types.ts`, `terminal-protocol.ts` (JSON-RPC `/services/forge-terminal`).
- `src/node/` — backend: оболочки как Theia `ShellProcess` (фронтенд подключается `TerminalWidget.start(id)`),
  пул тёплых оболочек (одна на проект + резерв), свои скрипты shell integration для zsh/bash/fish,
  события команд разбираются из вывода в backend — индикаторы работают без рендера.
- `src/browser/` — `terminal-service-api.ts` (контракт), `service/` (модель, RPC, восстановление,
  уведомления, перехват терминалов Theia и плагинов), `strip/` (полоса), `panel/` (панель: вкладки,
  кнопки ▶ скриптов, сплиты, Esc, замеры `forge:terminal-panel-*`), `xterm/` (метки команд,
  ссылки, подсветка ошибок, поиск, drop путей, запасной рендер без WebGL).

Хоткеи — в `packages/keymap`; DOM-контракт для e2e — `TerminalDom` в `terminal-service-api.ts`.
