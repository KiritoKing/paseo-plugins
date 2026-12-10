import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractClosingAssistantText, matchRecoverableError } from "../server/matcher";
import { type AutoRetrySettings, DEFAULT_AUTO_RETRY_SETTINGS } from "../shared/settings";

function settingsWith(patch: Partial<AutoRetrySettings>): AutoRetrySettings {
  return {
    ...DEFAULT_AUTO_RETRY_SETTINGS,
    ...patch,
    builtinRules: {
      ...DEFAULT_AUTO_RETRY_SETTINGS.builtinRules,
      ...(patch.builtinRules ?? {}),
    },
  };
}

describe("matchRecoverableError", () => {
  it("matches Codex model at capacity errors", () => {
    const match = matchRecoverableError({
      provider: "codex",
      outcome: {
        kind: "failed",
        error: { message: "Selected model is at capacity. Please try a different model." },
      },
      settings: DEFAULT_AUTO_RETRY_SETTINGS,
    });
    assert.equal(match?.ruleId, "builtin:codex-capacity");
  });

  it("matches AGY user location FAILED_PRECONDITION errors from real ACP logs", () => {
    const match = matchRecoverableError({
      provider: "antigravity",
      outcome: {
        kind: "failed",
        error: {
          message:
            "agent executor error: generating and executing: transport error (InvalidArgument, HTTP 400): User location is not supported for the API use.: FAILED_PRECONDITION (code 400): User location is not supported for the API use.",
        },
      },
      settings: DEFAULT_AUTO_RETRY_SETTINGS,
    });
    assert.equal(match?.ruleId, "builtin:agy-user-location");
  });

  it("matches AGY MODEL_CAPACITY_EXHAUSTED by code or 503 capacity message", () => {
    const byCode = matchRecoverableError({
      provider: "antigravity",
      outcome: {
        kind: "failed",
        error: { code: "MODEL_CAPACITY_EXHAUSTED", message: "Error 503" },
      },
      settings: DEFAULT_AUTO_RETRY_SETTINGS,
    });
    assert.equal(byCode?.ruleId, "builtin:agy-capacity");

    const byMessage = matchRecoverableError({
      provider: "antigravity-local",
      outcome: {
        kind: "failed",
        error: {
          message:
            "LLM call failed: modelAPI stream error: UNAVAILABLE (code 503): No capacity available for model gemini-4 on the server",
        },
      },
      settings: DEFAULT_AUTO_RETRY_SETTINGS,
    });
    assert.equal(byMessage?.ruleId, "builtin:agy-capacity");
  });

  it("matches Claude 529 overloaded errors on both failed and short completed turns", () => {
    const onFailed = matchRecoverableError({
      provider: "claude",
      outcome: {
        kind: "failed",
        error: { code: "overloaded_error", message: "Overloaded" },
      },
      settings: DEFAULT_AUTO_RETRY_SETTINGS,
    });
    assert.equal(onFailed?.ruleId, "builtin:claude-overload");

    const onCompleted = matchRecoverableError({
      provider: "claude",
      outcome: { kind: "completed" },
      closingAssistantText: "API Error: 529 Overloaded",
      settings: DEFAULT_AUTO_RETRY_SETTINGS,
    });
    assert.equal(onCompleted?.ruleId, "builtin:claude-overload");

    // Normal completed reply merely discussing 529 must NOT trigger retry.
    const normalReply = matchRecoverableError({
      provider: "claude",
      outcome: { kind: "completed" },
      closingAssistantText:
        "The server returned API Error: 529 earlier, which I documented in README.",
      settings: DEFAULT_AUTO_RETRY_SETTINGS,
    });
    assert.equal(normalReply, null);
  });

  it("matches generic transient stream disconnect and gateway errors", () => {
    const disconnect = matchRecoverableError({
      provider: "codex",
      outcome: {
        kind: "failed",
        error: { message: "stream disconnected before completion: ECONNRESET" },
      },
      settings: DEFAULT_AUTO_RETRY_SETTINGS,
    });
    assert.equal(disconnect?.ruleId, "builtin:transient-overload");

    const gateway = matchRecoverableError({
      provider: "opencode",
      outcome: {
        kind: "failed",
        error: { message: "HTTP 502 Bad Gateway from upstream" },
      },
      settings: DEFAULT_AUTO_RETRY_SETTINGS,
    });
    assert.equal(gateway?.ruleId, "builtin:transient-overload");
  });

  it("hard-excludes canceled, auth, billing/quota, and context length errors even with broad custom rules", () => {
    const broadCustom = settingsWith({
      customRules: [{ id: "all", label: "Catch All", pattern: ".*", providers: [], enabled: true }],
    });

    assert.equal(
      matchRecoverableError({
        provider: "codex",
        outcome: { kind: "canceled", reason: "user" },
        settings: broadCustom,
      }),
      null,
    );

    const blockedMessages = [
      "maximum context length exceeded",
      "HTTP 401 Unauthorized: invalid_api_key",
      "HTTP 403 permission_denied",
      "You've hit your weekly limit · resets Mon 9am",
      "Error: You're out of usage credits",
      "insufficient_quota: check your billing details",
    ];

    for (const message of blockedMessages) {
      assert.equal(
        matchRecoverableError({
          provider: "codex",
          outcome: { kind: "failed", error: { message } },
          settings: broadCustom,
        }),
        null,
        `Expected exclusion for: ${message}`,
      );
    }
  });

  it("respects custom regex rules, provider filters, disabled toggles, and invalid regex safely", () => {
    const settings = settingsWith({
      customRules: [
        { id: "bad", label: "Broken", pattern: "[unclosed(", providers: [], enabled: true },
        { id: "off", label: "Disabled", pattern: "foo_transient", providers: [], enabled: false },
        {
          id: "scoped",
          label: "My Proxy Retry",
          pattern: "proxy_glitch_\\d+",
          providers: ["antigravity"],
          enabled: true,
        },
      ],
    });

    assert.equal(
      matchRecoverableError({
        provider: "codex",
        outcome: { kind: "failed", error: { message: "proxy_glitch_500" } },
        settings,
      }),
      null,
    );

    const matched = matchRecoverableError({
      provider: "antigravity-local",
      outcome: { kind: "failed", error: { message: "proxy_glitch_500" } },
      settings,
    });
    assert.equal(matched?.ruleId, "custom:scoped");
    assert.equal(matched?.ruleLabel, "My Proxy Retry");

    // Disabled global switch blocks everything.
    assert.equal(
      matchRecoverableError({
        provider: "antigravity-local",
        outcome: { kind: "failed", error: { message: "proxy_glitch_500" } },
        settings: settingsWith({ enabled: false }),
      }),
      null,
    );
  });

  it("respects individual builtin rule toggles", () => {
    const settings = settingsWith({
      builtinRules: {
        codexCapacity: false,
        agyUserLocation: false,
        agyCapacity: true,
        transientOverloadAndDisconnect: false,
      },
    });

    assert.equal(
      matchRecoverableError({
        provider: "codex",
        outcome: {
          kind: "failed",
          error: { message: "Selected model is at capacity. Please try a different model." },
        },
        settings,
      }),
      null,
    );

    assert.equal(
      matchRecoverableError({
        provider: "antigravity",
        outcome: {
          kind: "failed",
          error: {
            message:
              "FAILED_PRECONDITION (code 400): User location is not supported for the API use.",
          },
        },
        settings,
      }),
      null,
    );
  });
});

describe("extractClosingAssistantText", () => {
  it("returns only the trailing assistant message after the last user message or tool call", () => {
    const text = extractClosingAssistantText([
      { type: "user_message", text: "hi" } as never,
      { type: "assistant_message", text: "first" } as never,
      { type: "tool_call", name: "Bash" } as never,
      { type: "assistant_message", text: "API Error: 529 Overloaded" } as never,
    ]);
    assert.equal(text, "API Error: 529 Overloaded");

    const afterToolOnly = extractClosingAssistantText([
      { type: "user_message", text: "hi" } as never,
      { type: "assistant_message", text: "API Error: 529 Overloaded" } as never,
      { type: "tool_call", name: "Bash" } as never,
    ]);
    assert.equal(afterToolOnly, "");
  });
});
