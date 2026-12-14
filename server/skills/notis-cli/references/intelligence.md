# Agent intelligence levels

One contract for repository and account-installed skills, served as `contract` by the read-only `LOCAL_NOTIS_GET_INTELLIGENCE_POLICY` tool together with the current harness mappings and a `contract_revision`. Skills request **low**, **medium** or **high** and never keep model names, version pins or effort tables; the runtime policy is the source of truth on every host.

| Level | Work |
| --- | --- |
| **low** | Bounded extraction, classification against a given rubric, formatting, repetitive generation from complete inputs. |
| **medium** | Synthesis, writing and reviewing prose from supplied evidence, moderately complex bounded work. |
| **high** | Default when unspecified: complex reasoning, investigation, coding, code review, orchestration. |

The user's explicit choice for this invocation (level, model, effort, harness or inheriting the session) wins without becoming a lasting preference.

## Resolving

```bash
notis tools exec LOCAL_NOTIS_GET_INTELLIGENCE_POLICY --arguments '{"harness":"codex","level":"low"}'
```

Harness keys: `notis`, `codex`, `claude_code`; omit arguments for all. Other hosts name their actual engine.

- Resolve model and reasoning effort together; level names are not effort names.
- Resolve once per delegated job and keep its `policy_revision` through claim, retry and completion.
- Validate the selection with the executing harness; policy is not proof of entitlement, quota or execution. Never substitute a model, buy API capacity or switch accounts when a selection is unavailable.
- Do not downgrade or restart the main session to apply a skill default.
- A single-model harness may inherit its configuration and disclose the level was not applied. An automated launcher that needs an exact selection stops before side effects when the policy is unavailable.

## Media, tests and provenance

Media and research engines are chosen by their tools, not by levels. Tests derive expected models from the policy and compare receipts exactly. Record the model that actually ran (from the execution receipt), not the level, and never rewrite historical receipts.

## Subscription execution

A level chooses intelligence, not payment authority; direct provider calls keep their approval policy. For subscription CLI subprocesses, remove provider API-key and base-URL variables from the child environment, keep native subscription credentials, and respect existing concurrency and usage limits.
