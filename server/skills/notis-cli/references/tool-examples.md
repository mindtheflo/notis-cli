# Toolkit examples

Namespaces: `notis` (native), `composio-*` (integrations), `mcp-*` (MCP servers). Use exact names from discovery.

```bash
notis tools search "list today's calendar events"
notis tools describe <returned-tool>
notis tools exec LOCAL_NOTIS_DATABASE_QUERY --arguments '{"protocol":1,"target":{"space_id":"<space id>","binding":"<binding id>"},"input":{"mode":"rows","page_size":10}}'
notis tools link github
notis tools link dataforseo --reconnect --credentials - < credentials.json   # secret stays out of shell history
```
