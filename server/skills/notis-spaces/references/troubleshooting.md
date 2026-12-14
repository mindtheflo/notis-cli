# Troubleshooting

| Failure | Check |
| --- | --- |
| Build or design check rejects a view | Follow the diagnostic; use the piece it names (`useShortcut`, `useLayerRoot`, tokens, `{en, fr}` copy) rather than disabling the rule. |
| Main-view conflict | Move or keep the existing claim explicitly; do not drop `main` to publish. |
| View-link warning after a write | The write is committed: resolve the link with `FIND_VIEWS`, do not insert again. |
| Empty list | Check schema, filter, binding and projection; tell an empty result from a denied read. |
| `connection_unavailable`, `render_read_unavailable` | The publisher reconnects the integration, or redeploys if already connected. Retries never clear it; never republish another person's Space with your connections. |
| Verify fails on a read | Add the fictional fixture case, never live data. |
| Write-on-load | Remove the side effect from the initial render. |
| Stale binding, schema or record | Read current state and merge; do not overwrite concurrent changes. |
| `client_update_required` | Update the Notis app or CLI and repeat. |
| `protocol_required`, `invalid_protocol`, 400 naming a `field` | Fix that field (native Space and database tools take `"protocol": 1`). |
| `network_error`, `network_timeout`, 502–504 | The CLI already retried safe calls. Check whether it happened, then rerun with the same `request_id` (a failed deploy names it). `ENOTFOUND`/`ECONNREFUSED`: this machine cannot reach Notis. |
| `render_timeout`, `render_temporarily_unavailable` | Render again; only `render_access_changed` means access changed. |
| Screenshot misses content | Check inner scrolling and lazy data; a failed capture is unverified. |
| Uncertain deployment | `notis doctor`, then read the same release before retrying. |
