# @forge/projects

Мультипроектность (этап 4): вкладки проектов, свой фронтенд Theia и свой plugin host на проект,
состояния active / warm / hibernated, Recent Projects, `forge <path>`, восстановление сессии.

Архитектура: [docs/stage4-design.md](../../docs/stage4-design.md).

- `src/common` — чистая логика (реестр, LRU, сон, формат сессии) и RPC-протоколы, с unit-тестами.
- `src/electron-main` — адаптер Electron: хост-окно, `WebContentsView` на проект, `~/.forge`.
- `src/electron-browser` — адаптер фронтенда (в каждом view): вкладки, команды, Recent Projects,
  хранилище состояния, мост к терминалам.
- `src/node` — backend: `git clone` для «Clone repository».
