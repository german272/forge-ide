# @forge/theme

Темы Forge Dark (по умолчанию) и Forge Light, дизайн-токены, монохромные иконки, шрифтовые стеки. Этап 1.

## Токены

Все цвета и размеры в компонентах — только через эти CSS-переменные. Имена — контракт, их не переименовываем
(можно добавлять новые). Источник значений — `src/common/tokens.ts` и `src/common/palettes.ts`;
`src/browser/style/tokens.css` проверяется unit-тестом на соответствие.

### Цвета

Цветовые токены следуют активной теме, в том числе VS Code-темам из плагинов. Каждый токен зарегистрирован
как цвет Theia `forge.<имя с точками>` (Theia выдаёт его как `--theia-forge-<имя>`), а `--forge-<имя>` —
алиас на него с запасным значением Forge Dark. Forge Dark/Light задают токены явно, для чужих тем
значение берётся из стандартного цвета workbench (колонка «чужая тема»).

| Токен | Forge Dark | Forge Light | Чужая тема | Назначение |
| --- | --- | --- | --- | --- |
| `--forge-bg` | #141518 | #FFFFFF | `editor.background` | фон редактора |
| `--forge-bg-panel` | #1C1D20 | #F7F8FA | `sideBar.background` | tool windows, шапка, статус-бар |
| `--forge-bg-popup` | #202125 | #FFFFFF | `editorWidget.background` | попапы, меню, диалоги |
| `--forge-bg-input` | #141518 | #FFFFFF | `input.background` | поля ввода |
| `--forge-bg-hover` | #2C2E33 | #DFE1E5 | `toolbar.hoverBackground` | кнопка под курсором |
| `--forge-bg-row-hover` | #232529 | #EBECF0 | `list.hoverBackground` | строка списка/дерева под курсором |
| `--forge-bg-active` | #36383D | #D3D5DB | `toolbar.activeBackground` | нажатая/включённая кнопка (открытое окно) |
| `--forge-bg-selected` | #2E436E | #D5E1FF | `list.activeSelectionBackground` | выделенная строка, список в фокусе |
| `--forge-bg-selected-inactive` | #2A2C31 | #E4E6EB | `list.inactiveSelectionBackground` | выделенная строка без фокуса |
| `--forge-border` | #2C2E33 | #EBECF0 | `panel.border` | разделители |
| `--forge-text` | #DFE1E5 | #1E1F22 | `foreground` | основной текст |
| `--forge-text-muted` | #9DA0A8 | #6C707E | `descriptionForeground` | вторичный текст (≥ 4.5:1 на `bg-panel`) |
| `--forge-text-selected` | #FFFFFF | #1E1F22 | `list.activeSelectionForeground` | текст на `bg-selected` |
| `--forge-icon` | #C9CCD1 | #6C707E | `icon.foreground` | монохромные иконки |
| `--forge-accent` | #3574F0 | #3574F0 | `focusBorder` | акцент: фокус, основная кнопка, линия активной вкладки |
| `--forge-accent-hover` | #4682FA | #3369D6 | `button.hoverBackground` | основная кнопка под курсором |
| `--forge-accent-muted` | #3574F04D | #3574F040 | 30% `forge.accent` | зоны drop, включённые опции |
| `--forge-accent-foreground` | #FFFFFF | #FFFFFF | `button.foreground` | текст на акценте |
| `--forge-link` | #6F9EF5 | #2E62D9 | `textLink.foreground` | ссылки, подсветка совпадений |
| `--forge-success` | #5FAD65 | #208A3C | `terminal.ansiGreen` | успех, добавлено |
| `--forge-warning` | #E0B252 | #C27D04 | `editorWarning.foreground` | предупреждение |
| `--forge-error` | #E06C75 | #DB3B4B | `editorError.foreground` | ошибка |
| `--forge-info` | #6F9EF5 | #3574F0 | `editorInfo.foreground` | информация |
| `--forge-shadow` | #00000059 | #0000002E | `widget.shadow` | тень попапов |

### Размеры, шрифты, анимация

| Токен | Значение |
| --- | --- |
| `--forge-header-height` | 40px |
| `--forge-statusbar-height` | 24px |
| `--forge-stripe-width` | 40px |
| `--forge-row-height` | 24px |
| `--forge-row-height-compact` | 20px |
| `--forge-radius` | 6px (кнопки, поля) |
| `--forge-radius-popup` | 8px (попапы, диалоги) |
| `--forge-space` | 4px (шаг отступов) |
| `--forge-icon-size` | 16px |
| `--forge-font-ui` | `'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif` |
| `--forge-font-code` | `'JetBrains Mono', Menlo, Consolas, monospace` |
| `--forge-font-size` | 13px |
| `--forge-font-size-small` | 12px (статус-бар) |
| `--forge-anim-panel` | 120ms (0ms при «уменьшить анимацию») |
| `--forge-anim-hover` | 80ms (0ms при «уменьшить анимацию») |
| `--forge-focus-ring` | `2px solid var(--forge-accent)` — для `outline` |

Анимации — только `transform` и `opacity`, длительность из `--forge-anim-*`: при системном
`prefers-reduced-motion` или настройке `forge.reduceMotion` токены становятся 0ms, а глобальное правило гасит
остальные анимации и переходы (на `body` ставится класс `forge-reduced-motion`).

## Иконки

Монохромные SVG 16×16 в стиле JetBrains New UI (штрих 1.4px, `currentColor`), исходник — `src/browser/icons.ts`.

Имена (контракт): `project`, `commit`, `structure`, `terminal`, `problems`, `git-log`, `branch`, `run`, `debug`,
`stop`, `search`, `settings`, `plus`, `close`, `chevron-down`, `chevron-right`, `more`, `notifications`, `find`,
`menu`, `minimize`, `maximize`, `pull`, `fetch`.

```html
<span class="forge-icon forge-icon-terminal"></span>   <!-- маска, красится color, 16×16 -->
```

```ts
import { forgeIconSvg, ForgeIconName } from '@forge/theme/lib/browser/icons';
element.innerHTML = forgeIconSvg('terminal');           // inline <svg>, stroke=currentColor
```

Размер меняется через `width`/`height` элемента (или `--forge-icon-size`). После правки `icons.ts`:
`npx tsc -b packages/theme && yarn --cwd packages/theme generate:icons` — пересоздаёт `style/icons.css`
(тест падает, если файл устарел).

## Темы

- Forge Dark (`forge-dark`) и Forge Light (`forge-light`) регистрируются так же, как VS Code-темы из плагинов:
  один JSON в формате VS Code (`src/common/theme-json.ts`) через `MonacoThemingService.registerParsedTheme`.
  Из него Theia берёт цвета workbench, Monaco — цвета редактора, TextMate — цвета синтаксиса.
  Темы видны в стандартном выборе темы (Preferences: Color Theme), переключаются без перезапуска.
- Команда `Forge: Toggle Dark/Light Theme` (`ForgeCommands.TOGGLE_THEME`): Forge Dark ↔ Forge Light;
  из любой другой темы — в Forge-тему противоположной яркости.
- `src/browser/style/polish.css` — общий стиль стандартных виджетов: радиусы, тени попапов, тонкие скруглённые
  скроллбары, кольцо фокуса 2px. Только токены, без цветов.

## Шрифты

Пока подключены только стеки с fallback (`--forge-font-ui`, `--forge-font-code`; ими же переопределены
`--theia-ui-font-family` и `--theia-code-font-family`). Inter и JetBrains Mono нужно поставлять с приложением —
это новая зависимость, ждёт согласия владельца. Варианты (оба шрифта под OFL-1.1):

- npm: `@fontsource-variable/inter` 5.3.1 (≈1.9 МБ в node_modules, все сабсеты) и
  `@fontsource-variable/jetbrains-mono` 5.3.1 (≈0.2 МБ). В сборку идут только нужные сабсеты (latin + cyrillic):
  порядка 100–150 КБ woff2 на шрифт.
- или положить woff2 (latin + cyrillic) прямо в `packages/theme/fonts/` с `@font-face` и `font-display: swap`.

В обоих случаях в `applications/electron/esbuild.mjs` стоит грузить `.woff2` как `file`, а не `dataurl`
(иначе шрифты инлайнятся base64 в CSS-бандл и замедляют старт).
