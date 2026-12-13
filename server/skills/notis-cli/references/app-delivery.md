# Space delivery

Use the canonical `notis-spaces` skill's entrypoint and [release guide](../../notis-spaces/references/release.md).
For hosted MCP fetch `notis://docs/notis-spaces` and `notis://docs/notis-spaces/references/release.md`.
User/repository no-deploy and explicit-consent policies take precedence over default delivery.

## Source operations

Use the Space CLI for source work because it carries the release lock, fixtures
and publication checks. Pull and edit the existing Vite and React views using
`@notis/sdk`. Use `spaces build` and `spaces verify` for the frozen source.
Follow the release guide for `spaces preview`, `spaces deploy` and `spaces promote`.

Database schemas have two routes: the native database tool (create with `links.add`
and `main_view`), or a `create` declaration in Space source that the deploy applies
atomically. Tool calls are also valid for testing runtime behavior after deployment.
