# Supporting commands and errors

- `notis whoami`: which account and endpoint a command targets.
- `notis doctor`: config, auth, routing and API reachability.
- `notis describe <command...>`: exact contract of a first-class command.

| Error | Fix |
| --- | --- |
| `auth_expired`, `auth_missing` | `notis login` (`--profile <name>` if not active) and have the user approve; for a `dev-*` profile restart `./dev.sh` in its worktree. Never copy or mint tokens. |
| `protocol_required`, `invalid_protocol` | Add `"protocol": 1` to the native Space or database call and rerun. |
| `client_update_required` | Run the returned `update_command`, then rerun. |
| `network_error`, `network_timeout`, 502/503/504 | The CLI already retried up to 3 times with the same idempotency key. Run `notis doctor`, read the target back, then rerun once with a longer `--timeout-ms` and the same `request_id`. |
| `document_outcome_unknown`, `record_file_outcome_unknown` | The CLI resends once with the same `request_id`; its receipt decides. Never repeat a write with a new ID. |

Deploys are not retried automatically: after a failure, run `notis doctor` and read back the Space's source revision and release state before retrying; an uncertain response is not a rollback. Never switch silently between a `./dev.sh` backend and a live account.
