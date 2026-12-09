# @forge/keymap

Раскладка клавиш WebStorm (этап 1). Источник истины — таблица «Горячие клавиши» в `docs/spec.md`;
в коде она записана декларативно в `src/common/webstorm-keymap.ts` (`WEBSTORM_KEYMAP`).

## Как устроено

- **Таблица** (`src/common/webstorm-keymap.ts`): на каждую строку ТЗ — запись с действием, командой,
  аргументом, клавишами Windows/Linux и macOS, `when`, этапом. macOS — по раскладке JetBrains «macOS»,
  а не механической заменой Ctrl→Cmd (Alt+1 → ⌘1, Ctrl+Shift+N → ⇧⌘O, Ctrl+Alt+S → ⌘, , Ctrl+Alt+←/→ → ⌘[ / ⌘],
  Shift+F10 / Shift+F9 → ⌃R / ⌃D и т. д.).
- **Регистрация** (`WebStormKeymapContribution.onStart`, после того как все KeybindingContribution
  зарегистрировали свои умолчания): регистрируются только записи, чья команда (или `fallbackCommand`)
  уже есть в CommandRegistry. Когда позже появляются новые команды (ленивые модули, плагины),
  план пересчитывается по `onCommandsChanged` и недостающие клавиши дорегистрируются.
  Команды будущих этапов перечислены в `KeymapFutureCommands` — пакеты этих этапов должны
  зарегистрировать именно эти id.
- **Физические клавиши.** Буквы, цифры и знаки регистрируются как scan-коды (`cmd+shift+o` →
  `cmd+shift+[KeyO]`, см. `toPhysicalKeybinding`). Theia 1.77 разрешает обычную букву как
  логический символ текущей раскладки: на русской раскладке `cmd+shift+o` превращается в
  `meta+o@shift` и не совпадает ни с одним нажатием. Сочетания JetBrains позиционные, поэтому
  ⇧⌘O работает на любой раскладке. В таблице клавиши записаны в обычном виде.
- **Конфликты с умолчаниями Theia / VS Code.** В Theia 1.77 внутри DEFAULT-скоупа выигрывает
  зарегистрированная позже привязка, но привязка с `when` на локальном контекстном ключе фокуса
  (например, `editorTextFocus` в Monaco) перебивает её. Поэтому просто зарегистрировать свою мало:
  `ForgeKeybindingRegistry` (rebind `KeybindingRegistry`) скрывает («затеняет») конфликтующие
  DEFAULT-привязки и возвращает их при переключении на VS Code. Политика записи:
  - `replace` (по умолчанию) — скрываются все чужие привязки на тот же аккорд (сравнение по
    разрешённой под раскладку последовательности; запись занимает и физический аккорд, и логическое
    разрешение своих клавиш, потому что умолчания вида `ctrlcmd+shift+o` разрешаются во второе), кроме привязок той же команды и
    записей `-command`;
  - `layer` — умолчания остаются, запись выигрывает только в своём `when` (терминальные клавиши).
  - `passthrough`-привязки терминала (Ctrl/Alt+буква и Alt+цифра уходят в shell) не трогаются,
    как «Override IDE shortcuts» в JetBrains; исключение — записи с `winsInTerminal`
    (окна инструментов: Alt+1 и т. п. работают и из терминала).
  - На каждый аккорд `replace`-записи ставится no-op привязка с низшим приоритетом
    (`forge.keymap.swallowKey`): если команда сейчас выключена (Back без истории), клавиша ничего
    не делает, а не проваливается во встроенный обработчик Monaco (⌘[ иначе сдвинул бы строки).
  - Привязки, которые регистрируются позже (плагины VS Code при старте plugin host), тоже
    скрываются, если конфликтуют. USER (keymaps.json) и WORKSPACE не трогаются: пользователь
    всегда может переназначить любую клавишу.
- **Shift Shift** (`DoubleShiftDetector`): чистая машина состояний — два отпускания Shift не дальше
  300 мс друг от друга, без других клавиш (включая модификаторы) и кликов мыши между ними.
  Shift+буква не срабатывает. Слушатели keydown/keyup в capture-фазе на `window`, потеря фокуса
  окна сбрасывает состояние. Выполняет `forge.searchEverywhere`, пока её нет — Theia quick open.
- **Esc → редактор**: не keybinding (иначе Esc перестал бы доходить до диалогов, подсказок,
  поиска в дереве). Слушатель в bubble-фазе выполняет `forge.focusEditor`, только если Esc никто
  не обработал (`defaultPrevented`), фокус не в редакторе, терминале, quick input и не в диалоге.

## Настройка `forge.keymap`

`"webstorm"` (по умолчанию) или `"vscode"`. При `"vscode"` не применяется ничего из этого пакета
(ни привязки, ни Shift Shift, ни Esc) — остаются умолчания Theia ≈ VS Code. Переключение
применяется сразу, без перезапуска. Выбор раскладки при первом запуске — этап 7.

## Известные ограничения

- Если клавиатурная раскладка ОС меняется на ходу, конфликты пересчитываются только при следующем
  изменении команд или настройки.
- Ctrl+K (Commit, этап 5) как полный аккорд делает недостижимыми чорды VS Code вида Ctrl+K Ctrl+S —
  так же, как в WebStorm.
- На Windows Ctrl+Alt+буква совпадает с AltGr: на раскладках, где AltGr+S/K/Z даёт символ,
  Theia помечает такую привязку неактивной.

## Таблица

Генерируется из кода (`renderKeymapTable` в `src/common/keymap-docs.ts`); unit-тест сверяет её с README.
«Stage» — этап ТЗ, на котором появляется команда; запись регистрируется, как только команда есть.

<!-- keymap-table:begin -->
| Action | Windows / Linux | macOS | Command | When | Stage | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Search Everywhere | `Shift Shift` | `⇧⇧` | `forge.searchEverywhere`, fallback `file-search.openFile` |  | 1 |  |
| Find Action | `Ctrl+Shift+A` | `⇧⌘A` | `workbench.action.showCommands` |  | 1 |  |
| Go to File | `Ctrl+Shift+N` | `⇧⌘O` | `file-search.openFile` |  | 1 |  |
| Recent Files | `Ctrl+E` | `⌘E` | `workbench.action.showAllEditors` |  | 1 | Theia has no recent-files popup: shows the opened editors for now. |
| Find in Files | `Ctrl+Shift+F` | `⇧⌘F` | `forge.find.inFiles`, fallback `search-in-workspace.open` |  | 2 |  |
| Replace in Files | `Ctrl+Shift+R` | `⇧⌘R` | `forge.find.replaceInFiles`, fallback `search-in-workspace.replace` |  | 2 |  |
| Find tool window | `Alt+3` | `⌘3` | `forge.toolWindow.toggle` (`find`) |  | 2 |  |
| Next occurrence (Find window) | `Ctrl+Alt+↓` | `⌥⌘↓` | `forge.find.nextOccurrence` |  | 2 |  |
| Previous occurrence (Find window) | `Ctrl+Alt+↑` | `⌥⌘↑` | `forge.find.previousOccurrence` |  | 2 |  |
| Navigate Back | `Ctrl+Alt+←` | `⌘[` | `textEditor.commands.go.back` |  | 1 |  |
| Navigate Forward | `Ctrl+Alt+→` | `⌘]` | `textEditor.commands.go.forward` |  | 1 |  |
| Next project (recent order) | `Ctrl+Tab` | `⌃Tab` | `forge.projects.next` |  | 4 | macOS keeps ⌃Tab, as the JetBrains Switcher does. |
| Previous project (recent order) | `Ctrl+Shift+Tab` | `⌃⇧Tab` | `forge.projects.previous` |  | 4 |  |
| Project by number (1) | `Ctrl+Alt+1` | `⌥⌘1` | `forge.projects.switchTo` (`1`) |  | 4 | No JetBrains default exists; macOS uses ⌥⌘ by the Ctrl→Cmd rule. |
| Project by number (2) | `Ctrl+Alt+2` | `⌥⌘2` | `forge.projects.switchTo` (`2`) |  | 4 |  |
| Project by number (3) | `Ctrl+Alt+3` | `⌥⌘3` | `forge.projects.switchTo` (`3`) |  | 4 |  |
| Project by number (4) | `Ctrl+Alt+4` | `⌥⌘4` | `forge.projects.switchTo` (`4`) |  | 4 |  |
| Project by number (5) | `Ctrl+Alt+5` | `⌥⌘5` | `forge.projects.switchTo` (`5`) |  | 4 |  |
| Project by number (6) | `Ctrl+Alt+6` | `⌥⌘6` | `forge.projects.switchTo` (`6`) |  | 4 |  |
| Project by number (7) | `Ctrl+Alt+7` | `⌥⌘7` | `forge.projects.switchTo` (`7`) |  | 4 |  |
| Project by number (8) | `Ctrl+Alt+8` | `⌥⌘8` | `forge.projects.switchTo` (`8`) |  | 4 |  |
| Project by number (9) | `Ctrl+Alt+9` | `⌥⌘9` | `forge.projects.switchTo` (`9`) |  | 4 |  |
| Project tool window | `Alt+1` | `⌘1` | `forge.toolWindow.toggle` (`project`) |  | 1 |  |
| Commit tool window | `Alt+0` | `⌘0` | `forge.toolWindow.toggle` (`commit`) |  | 5 |  |
| Git (Log) tool window | `Alt+9` | `⌘9` | `forge.toolWindow.toggle` (`git-log`) |  | 6 |  |
| Structure tool window | `Alt+7` | `⌘7` | `forge.toolWindow.toggle` (`structure`) |  | 1 |  |
| Problems tool window | `Alt+6` | `⌘6` | `forge.toolWindow.toggle` (`problems`) |  | 1 |  |
| Terminal: show / hide | `Alt+F12` | `⌥F12` | `forge.toolWindow.toggle` (`terminal`) |  | 1 |  |
| Terminal: show / hide (alternative) | `` Ctrl+` `` | `` ⌃` `` | `forge.toolWindow.toggle` (`terminal`) |  | 1 | macOS keeps ⌃ + backquote: ⌘ + backquote cycles windows in macOS. |
| Terminal: next tab | `Alt+→` | `⇧⌘]` | `forge.terminal.next` | `terminalFocus \|\| forgeTerminalFocus` | 3 | JetBrains "Select Next Tab"; macOS ⌘⇧] (⌃→ switches Spaces). |
| Terminal: previous tab | `Alt+←` | `⇧⌘[` | `forge.terminal.previous` | `terminalFocus \|\| forgeTerminalFocus` | 3 |  |
| Terminal: new tab | `Ctrl+Shift+T` | `⌘T` | `forge.terminal.new`, fallback `terminal:new` | `terminalFocus \|\| forgeTerminalFocus` | 3 | JetBrains terminal "New Session"; outside the terminal the default binding stays. |
| Terminal: split right | `Ctrl+Shift+D` | `⇧⌘D` | `forge.terminal.splitRight` | `terminalFocus \|\| forgeTerminalFocus` | 3 |  |
| Terminal: find in output | `Ctrl+F` | `⌘F` | `forge.terminal.find` | `terminalFocus \|\| forgeTerminalFocus` | 3 |  |
| Terminal: previous command | `Ctrl+↑` | `⌘↑` | `forge.terminal.previousCommand` | `terminalFocus \|\| forgeTerminalFocus` | 3 | Shell integration (OSC 133): scrolls to the prompt of the previous command. |
| Terminal: next command | `Ctrl+↓` | `⌘↓` | `forge.terminal.nextCommand` | `terminalFocus \|\| forgeTerminalFocus` | 3 |  |
| Terminal: Escape returns focus to the editor | `Esc` | `Esc` | `forge.terminal.escapeToEditor` | `forgeTerminalFocus && !forgeTerminalAltScreen` | 3 | The panel stays open. Full-screen apps (vim, less) keep Escape. |
| Terminal: second Escape hides the panel | `Esc` | `Esc` | `forge.terminal.hidePanel` | `forgeTerminalEscArmed` | 3 | Armed for 3 s by the first Escape; works with no editor open too. |
| Hide all tool windows | `Ctrl+Shift+F12` | `⇧⌘F12` | `forge.toolWindow.hideAll` |  | 1 |  |
| Return focus to the editor | `Esc` | `Esc` | `forge.focusEditor` | `!editorFocus && !terminalFocus && !forgeTerminalFocus && !inQuickOpen && !panelFocus` | 1 | Fires only if no dialog, popup, tree search or the terminal consumed Escape. |
| Commit | `Ctrl+K` | `⌘K` | `forge.git.commit` |  | 5 |  |
| Commit and Push | `Ctrl+Alt+K` | `⌥⌘K` | `forge.git.commitAndPush` |  | 5 |  |
| Push | `Ctrl+Shift+K` | `⇧⌘K` | `forge.git.push` |  | 5 |  |
| Update Project (pull) | `Ctrl+T` | `⌘T` | `forge.git.updateProject` |  | 5 |  |
| Branches | `` Ctrl+Shift+` `` | `` ⌃⇧` `` | `forge.git.branches` |  | 5 | macOS keeps ⌃⇧ + backquote: ⌘⇧ + backquote cycles windows in macOS. Least certain macOS mapping. |
| Rollback changes in file | `Ctrl+Alt+Z` | `⌥⌘Z` | `forge.git.rollbackFile` |  | 5 |  |
| Diff: next change | `F7` | `F7` | `forge.diff.nextChange` | `forgeDiffFocus` | 5 |  |
| Diff: previous change | `Shift+F7` | `⇧F7` | `forge.diff.previousChange` | `forgeDiffFocus` | 5 |  |
| Run | `Shift+F10` | `⌃R` | `forge.run.run` |  | 3 |  |
| Debug | `Shift+F9` | `⌃D` | `forge.run.debug` |  | 3 | The spec gives debugging no stage; assumed together with run configurations. |
| Stop | `Ctrl+F2` | `⌘F2` | `forge.run.stop` |  | 3 |  |
| Rename (symbol in editor) | `Shift+F6` | `⇧F6` | `editor.action.rename` | `editorHasRenameProvider && editorTextFocus && !editorReadonly` | 1 |  |
| Rename (file in the project tree) | `Shift+F6` | `⇧F6` | `file.rename` | `filesExplorerFocus` | 1 |  |
| Duplicate line or selection | `Ctrl+D` | `⌘D` | `editor.action.duplicateSelection` | `editorTextFocus && !editorReadonly` | 1 | Replaces VS Code's Cmd+D (next occurrence), which moves to Ctrl+G / Alt+J as in WebStorm. |
| Show Diff (Commit tool window) | `Ctrl+D` | `⌘D` | `forge.git.commitView.showDiff` | `forgeCommitTreeFocus` | 5 |  |
| Add selection for next occurrence | `Alt+J` | `⌃G` | `editor.action.addSelectionToNextFindMatch` | `editorFocus` | 1 |  |
| Go to line | `Ctrl+G` | `⌘L` | `editor.action.gotoLine` | `editorFocus` | 1 |  |
| Settings | `Ctrl+Alt+S` | `⌘,` | `preferences:open` |  | 1 |  |
<!-- keymap-table:end -->
