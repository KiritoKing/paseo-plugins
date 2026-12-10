# @chlrc/paseo-auto-retry

[中文说明](README.zh-CN.md)

Paseo plugin that watches main agent sessions and automatically sends a bounded follow-up prompt after recoverable transient harness errors.

## Features

- **Built-in error rules** (individually toggleable in Settings):
  - Codex model capacity (`Selected model is at capacity`)
  - Antigravity user location precondition (`FAILED_PRECONDITION: User location is not supported for the API use`)
  - Antigravity model capacity (`MODEL_CAPACITY_EXHAUSTED` / 503 capacity errors)
  - Claude and generic 529 overload, 502/503/504 gateway errors, and transient stream disconnects
- **Custom regex rules**: Add, toggle, and delete case-insensitive regex rules with optional provider filters in Settings.
- **Safety guardrails**:
  - Main sessions only (skips subagents and background helpers).
  - Hard-excludes canceled turns, auth failures (401/403), billing/quota exhaustion, and context-length errors.
  - Pre-send state re-check cancels if the session is archived, running, waiting for permissions, or received a newer user message.
- **In-conversation countdown pill**: Appears only while a retry is scheduled, with one-click **Retry now** and **Cancel**.

## Semantic boundary

Paseo plugins cannot intercept a provider harness's internal HTTP calls for zero-message in-place retries. This plugin listens to `agent.turn.after` and sends a follow-up prompt through `paseo.agents.ref(id).send(...)` to continue in the same conversation context.

## Development

From the repository root:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @chlrc/paseo-auto-retry typecheck
pnpm --filter @chlrc/paseo-auto-retry test
paseo plugin install ./packages/paseo-auto-retry
```
