# Forge smoke fixture

A small polyglot workspace for `e2e/smoke/plugins-smoke.e2e.ts`: one file per language / tool of the
20 smoke-test plugins. The test copies it to a temporary folder (and makes it a git repository) before
launching Forge, so nothing here is ever modified.
