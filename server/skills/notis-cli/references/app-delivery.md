# Space delivery

Follow the `notis-spaces` skill and its [release guide](../../notis-spaces/references/release.md) (hosted MCP: `notis://docs/notis-spaces/references/release.md`). User or repository no-deploy and explicit-consent policies override default delivery.

Do source work with `notis spaces` commands, which carry the release lock, fixtures and publication checks: pull, edit the Vite/React views (`@notis/sdk`), then `spaces build` and `spaces verify` before `preview`, `deploy` or `promote`. Create a database either with `LOCAL_NOTIS_DATABASE_UPSERT_DATABASE` (`links.add` plus `main_view`) or with a `create` declaration in Space source that the deploy applies atomically.
