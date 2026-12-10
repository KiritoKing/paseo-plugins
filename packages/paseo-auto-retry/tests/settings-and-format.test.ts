import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatDuration, formatPillLabel, remainingSeconds } from "../client/format";
import {
  cancelPendingRpc,
  listPendingRpc,
  pendingChangesSubscription,
  retryNowRpc,
} from "../shared/rpc";
import {
  autoRetrySettings,
  formatBackoffSeconds,
  parseBackoffSecondsInput,
  parseProvidersInput,
  validateRegexPattern,
} from "../shared/settings";

describe("shared contracts", () => {
  it("registers valid lowercase RPC, subscription, and settings contracts", () => {
    assert.equal(autoRetrySettings.id, "auto-retry");
    assert.equal(listPendingRpc.name, "auto-retry.pending.list");
    assert.equal(retryNowRpc.name, "auto-retry.pending.retry_now");
    assert.equal(cancelPendingRpc.name, "auto-retry.pending.cancel");
    assert.equal(pendingChangesSubscription.name, "auto-retry.pending.changes");
  });
});

describe("settings helpers", () => {
  it("parses and formats backoff seconds", () => {
    assert.deepEqual(parseBackoffSecondsInput("5, 15, 45"), [5, 15, 45]);
    assert.deepEqual(parseBackoffSecondsInput("3，10  30"), [3, 10, 30]);
    assert.equal(parseBackoffSecondsInput(""), null);
    assert.equal(parseBackoffSecondsInput("0, 5"), null);
    assert.equal(parseBackoffSecondsInput("5, 999"), null);
    assert.equal(parseBackoffSecondsInput("5, abc"), null);
    assert.equal(formatBackoffSeconds([5, 15, 45]), "5, 15, 45");
  });

  it("parses provider filters and validates regex patterns", () => {
    assert.deepEqual(parseProvidersInput("Codex, antigravity, codex"), ["codex", "antigravity"]);
    assert.equal(validateRegexPattern("model.*capacity"), null);
    assert.notEqual(validateRegexPattern(""), null);
    assert.notEqual(validateRegexPattern("[broken("), null);
  });
});

describe("composer pill formatters", () => {
  it("formats countdown and sending labels cleanly", () => {
    const base = Date.parse("2026-12-10T10:00:00.000Z");
    assert.equal(remainingSeconds("2026-12-10T10:00:12.400Z", base), 13);
    assert.equal(formatDuration(13), "13s");
    assert.equal(formatDuration(60), "1m");
    assert.equal(formatDuration(75), "1m 15s");

    assert.equal(
      formatPillLabel(
        {
          id: "1",
          agentId: "a",
          workspaceId: "w",
          provider: "codex",
          ruleId: "builtin:codex-capacity",
          ruleLabel: "Codex 模型容量不足",
          errorSummary: "Selected model is at capacity",
          attempt: 1,
          maxRetries: 3,
          dueAt: "2026-12-10T10:00:12.000Z",
          state: "scheduled",
        },
        base,
      ),
      "Retry 1/3 · 12s",
    );

    assert.equal(
      formatPillLabel(
        {
          id: "1",
          agentId: "a",
          workspaceId: "w",
          provider: "codex",
          ruleId: "builtin:codex-capacity",
          ruleLabel: "Codex model capacity",
          errorSummary: "Selected model is at capacity",
          attempt: 2,
          maxRetries: 3,
          dueAt: "2026-12-10T10:00:00.000Z",
          state: "sending",
        },
        base,
      ),
      "Retrying 2/3",
    );
  });
});
