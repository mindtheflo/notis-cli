### Toolkit mental model

Typical toolkit namespaces include:

- `notis` for native Notis tools
- `composio-*` for Composio-backed integrations
- `mcp-*` for MCP-backed tools

### Tool access examples

Use `notis tools toolkits` for a requested inventory. For a lookup, search
only when the capability is unknown. Use `describe` or `--get-schema` when
the returned schema is incomplete. Use the exact name from discovery.

```bash
npx --package @notis_ai/cli@latest -- notis tools search "list today's calendar events"
npx --package @notis_ai/cli@latest -- notis tools describe <returned-tool>
```

Validate a mutation by adding `--dry-run` to its intended call. These examples
show reads against an already identified database and Space binding.

Execute a tool call:

```bash
npx --package @notis_ai/cli@latest -- notis tools exec LOCAL_NOTIS_DATABASE_GET_DATABASE --arguments '{"database_id":"<tasks database id>"}'
npx --package @notis_ai/cli@latest -- notis tools exec LOCAL_NOTIS_DATABASE_QUERY --arguments '{"protocol":1,"target":{"space_id":"<space id>","binding":"<binding id>"},"input":{"mode":"rows","page_size":10}}'
```

Connect a missing toolkit:

```bash
npx --package @notis_ai/cli@latest -- notis tools link github
```

Reconnect a credential-based toolkit without putting the secret in shell history:

```bash
npx --package @notis_ai/cli@latest -- notis tools link dataforseo --reconnect --credentials - < credentials.json
```
