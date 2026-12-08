# @forge/layout

Шапка с вкладками проектов, полосы tool windows, статус-бар. Этап 1.

- `src/common/` — чистая логика без Theia (раскладка кнопок по зонам, хлебные крошки, порядок статус-бара,
  оформление окна), покрыта unit-тестами.
- `src/browser/` — адаптеры Theia: `ForgeApplicationShell` (раскладка WebStorm), `ForgeSidePanelHandler`
  (без activity bar), `ForgeWidgetAreaResolver` (куда докуются окна), `ToolWindowManager` (открыть/скрыть/
  перенести), виджеты шапки и полос, `ForgeStatusBarViewModel` (порядок элементов статус-бара).
- `src/electron-main/` — окно без системной шапки (macOS: `titleBarStyle: 'hidden'`, Windows/Linux: frameless).

Новые окна инструментов (Git Log, Run, Find) регистрируются через `ToolWindowContribution`
(`src/browser/tool-window-registry.ts`); источник вкладок проектов — `ProjectTabsProvider`
(`src/browser/project-tabs-provider.ts`), на этапе 4 его подменяет ProjectManager.
