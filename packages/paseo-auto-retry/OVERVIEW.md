# Paseo Auto Retry

Paseo Auto Retry watches ended turns on main agent sessions and automatically sends a follow-up prompt after a bounded backoff delay when an agent harness returns a recoverable transient error.

When a turn ends with a matching error, the daemon schedules a retry timer using the configured backoff schedule (default 5, 15, and 45 seconds with 15% jitter, up to 3 consecutive attempts). While a retry is waiting, a composer pill appears in that conversation showing the attempt count and live countdown. Clicking the pill opens a popover where you can send the follow-up immediately or cancel the pending retry.

## Setup

Requires Paseo daemon and app 0.16.0 or later with plugins enabled. No separate account, API key, or external tool is required. Open Settings > Plugins > Auto Retry to adjust the policy, toggle built-in rules, or add custom regular expression rules. Settings are stored per host and apply to clients connected to that daemon.

## Rules and controls

Built-in rules can be toggled individually:

- Codex model capacity errors (`Selected model is at capacity`)
- Antigravity user location precondition errors (`FAILED_PRECONDITION: User location is not supported for the API use`)
- Antigravity model capacity errors (`MODEL_CAPACITY_EXHAUSTED` and 503 capacity notices)
- Claude and generic 529 overload errors, 502/503/504 upstream errors, and transient stream disconnects (`ECONNRESET`, `ETIMEDOUT`, `socket hang up`, `unexpected EOF`)

Custom rules accept case-insensitive regular expressions (up to 30 rules) with optional provider filters, evaluated only against failed turns.

## Safety and data access

Only main sessions are retried. Subagents and background agents are skipped. Canceled turns, authentication errors (401/403), billing or usage-quota exhaustion notices, and context-length errors are always excluded even when custom regex rules are present.

Before dispatching a scheduled follow-up, the daemon re-reads the agent state and cancels the retry if the session is archived, already running, waiting for a permission prompt, or has received a newer user message. Starting a new turn, archiving the session, or disabling the plugin in Settings cancels pending timers immediately.

The plugin reads turn outcomes, agent state, and its own host settings on the daemon. For Claude sessions with the transient overload rule enabled, it inspects the latest turn's closing assistant text to catch 529 errors reported as completed turns. It does not scan workspace files, contact external services, or store credentials. Follow-up prompts are sent to the existing conversation through Paseo's standard agent API, creating a new user turn rather than replaying the provider's internal HTTP request in place. Pending timers live in subprocess memory and are cleared when the plugin reloads or stops.
