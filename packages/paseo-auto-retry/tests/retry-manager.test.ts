import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PluginHookAgent } from "@getpaseo/plugin/server";
import { createRetryManager, type RetryPaseoApi } from "../server/retry-manager";
import { type AutoRetrySettings, DEFAULT_AUTO_RETRY_SETTINGS } from "../shared/settings";

interface FakeTimer {
  id: number;
  fn: () => void;
  fireAt: number;
  cleared: boolean;
}

function createFakeClock(startMs = 1_700_000_000_000) {
  let currentMs = startMs;
  let nextId = 1;
  const timers: FakeTimer[] = [];

  return {
    now: () => currentMs,
    setTimer: (fn: () => void, ms: number) => {
      const entry: FakeTimer = { id: nextId++, fn, fireAt: currentMs + ms, cleared: false };
      timers.push(entry);
      return entry as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (handle: ReturnType<typeof setTimeout>) => {
      const entry = handle as unknown as FakeTimer;
      entry.cleared = true;
    },
    advanceBy: async (ms: number) => {
      currentMs += ms;
      const ready = timers.filter((t) => !t.cleared && t.fireAt <= currentMs);
      for (const timer of ready) {
        timer.cleared = true;
        timer.fn();
      }
      await Promise.resolve();
      await Promise.resolve();
    },
    activeTimerCount: () => timers.filter((t) => !t.cleared).length,
  };
}

function makeAgent(overrides: Partial<PluginHookAgent> = {}): PluginHookAgent {
  return {
    id: "agent-1",
    workspaceId: "ws-1",
    parentAgentId: null,
    provider: "codex",
    cwd: "/tmp/repo",
    title: "Test",
    background: false,
    metadata: {},
    ...overrides,
  };
}

interface FakeAgentState {
  status: "idle" | "running" | "error" | "initializing" | "closed";
  archivedAt: string | null;
  pendingPermissions: unknown[];
  attentionReason: "finished" | "error" | "permission" | null;
  lastUserMessageAt: string | null;
}

function createFakeApi(initialState: Partial<FakeAgentState> = {}) {
  const state: FakeAgentState = {
    status: "idle",
    archivedAt: null,
    pendingPermissions: [],
    attentionReason: "error",
    lastUserMessageAt: "2026-12-10T10:00:00.000Z",
    ...initialState,
  };
  const sentPrompts: Array<{ agentId: string; prompt: string }> = [];

  const api = {
    agents: {
      ref: (agentId: string) => ({
        refresh: async () => ({ agent: { ...state } }),
        send: async (prompt: string) => {
          sentPrompts.push({ agentId, prompt });
        },
        timeline: {
          refetch: async () => ({ entries: [] }),
        },
      }),
    },
  } as unknown as RetryPaseoApi;

  return { api, state, sentPrompts };
}

describe("createRetryManager", () => {
  it("retries up to maxRetries across consecutive failures and stops afterward", async () => {
    const clock = createFakeClock();
    const { api, sentPrompts } = createFakeApi();
    const settings: AutoRetrySettings = {
      ...DEFAULT_AUTO_RETRY_SETTINGS,
      maxRetries: 3,
      backoffSeconds: [5, 10, 20],
    };
    const manager = createRetryManager({
      readSettings: async () => settings,
      now: clock.now,
      random: () => 0.5, // zero jitter
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      log: () => {},
    });

    const agent = makeAgent();
    const failEvent = {
      agent,
      turnId: "t-1",
      outcome: {
        kind: "failed" as const,
        error: { message: "Selected model is at capacity. Please try a different model." },
      },
    };

    // Failure 1 -> schedules attempt 1 in 5s
    await manager.onTurnAfter(failEvent, api);
    assert.equal(manager.listPending().length, 1);
    assert.equal(manager.listPending()[0]!.attempt, 1);
    await clock.advanceBy(5_000);
    assert.equal(sentPrompts.length, 1);
    assert.equal(sentPrompts[0]!.prompt, settings.continuePrompt);

    // Simulated auto-retry turn starts (within window, should NOT reset counter)
    manager.onTurnBefore(agent);

    // Failure 2 -> schedules attempt 2 in 10s
    await manager.onTurnAfter({ ...failEvent, turnId: "t-2" }, api);
    assert.equal(manager.listPending()[0]!.attempt, 2);
    await clock.advanceBy(10_000);
    assert.equal(sentPrompts.length, 2);

    manager.onTurnBefore(agent);

    // Failure 3 -> schedules attempt 3 in 20s
    await manager.onTurnAfter({ ...failEvent, turnId: "t-3" }, api);
    assert.equal(manager.listPending()[0]!.attempt, 3);
    await clock.advanceBy(20_000);
    assert.equal(sentPrompts.length, 3);

    manager.onTurnBefore(agent);

    // Failure 4 -> maxRetries (3) reached, no new timer scheduled
    await manager.onTurnAfter({ ...failEvent, turnId: "t-4" }, api);
    assert.equal(manager.listPending().length, 0);
    assert.equal(clock.activeTimerCount(), 0);

    // A successful turn resets the counter so a future failure can retry again
    await manager.onTurnAfter({ agent, turnId: "t-5", outcome: { kind: "completed" } }, api);
    await manager.onTurnAfter({ ...failEvent, turnId: "t-6" }, api);
    assert.equal(manager.listPending().length, 1);
    assert.equal(manager.listPending()[0]!.attempt, 1);

    manager.dispose();
  });

  it("skips subagents and background agents", async () => {
    const clock = createFakeClock();
    const { api } = createFakeApi();
    const manager = createRetryManager({
      readSettings: async () => DEFAULT_AUTO_RETRY_SETTINGS,
      now: clock.now,
      random: () => 0.5,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      log: () => {},
    });

    const outcome = {
      kind: "failed" as const,
      error: {
        message: "FAILED_PRECONDITION (code 400): User location is not supported for the API use.",
      },
    };

    await manager.onTurnAfter(
      { agent: makeAgent({ id: "sub-1", parentAgentId: "agent-1" }), turnId: "t-1", outcome },
      api,
    );
    await manager.onTurnAfter(
      { agent: makeAgent({ id: "bg-1", background: true }), turnId: "t-2", outcome },
      api,
    );

    assert.equal(manager.listPending().length, 0);
    assert.equal(clock.activeTimerCount(), 0);
    manager.dispose();
  });

  it("cancels pending retry on user turn, archive, permission request, or disabling in settings", async () => {
    const clock = createFakeClock();
    const { api, sentPrompts } = createFakeApi();
    const manager = createRetryManager({
      readSettings: async () => DEFAULT_AUTO_RETRY_SETTINGS,
      now: clock.now,
      random: () => 0.5,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      log: () => {},
    });

    const agent = makeAgent({ provider: "antigravity" });
    const event = {
      agent,
      turnId: "t-1",
      outcome: {
        kind: "failed" as const,
        error: {
          message:
            "FAILED_PRECONDITION (code 400): User location is not supported for the API use.",
        },
      },
    };

    await manager.onTurnAfter(event, api);
    assert.equal(manager.listPending().length, 1);
    manager.onTurnBefore(agent);
    assert.equal(manager.listPending().length, 0);

    await manager.onTurnAfter(event, api);
    manager.onPermissionBefore(agent);
    assert.equal(manager.listPending().length, 0);

    await manager.onTurnAfter(event, api);
    manager.onArchiveAfter(agent);
    assert.equal(manager.listPending().length, 0);

    await manager.onTurnAfter(event, api);
    manager.onSettingsUpdated({ ...DEFAULT_AUTO_RETRY_SETTINGS, enabled: false });
    assert.equal(manager.listPending().length, 0);

    await clock.advanceBy(60_000);
    assert.equal(sentPrompts.length, 0);
    manager.dispose();
  });

  it("aborts scheduled send if agent became running or received a newer user message", async () => {
    const clock = createFakeClock();
    const { api, state, sentPrompts } = createFakeApi();
    const manager = createRetryManager({
      readSettings: async () => DEFAULT_AUTO_RETRY_SETTINGS,
      now: clock.now,
      random: () => 0.5,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      log: () => {},
    });

    const agent = makeAgent();
    await manager.onTurnAfter(
      {
        agent,
        turnId: "t-1",
        outcome: {
          kind: "failed",
          error: { message: "Selected model is at capacity. Please try a different model." },
        },
      },
      api,
    );

    // User sent a message before timer fired
    state.lastUserMessageAt = "2026-12-10T10:00:03.000Z";
    await clock.advanceBy(5_000);
    assert.equal(sentPrompts.length, 0);
    assert.equal(manager.listPending().length, 0);
    manager.dispose();
  });

  it("supports manual retryNow and cancel actions", async () => {
    const clock = createFakeClock();
    const { api, sentPrompts } = createFakeApi();
    const manager = createRetryManager({
      readSettings: async () => DEFAULT_AUTO_RETRY_SETTINGS,
      now: clock.now,
      random: () => 0.5,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      log: () => {},
    });

    const agent = makeAgent();
    await manager.onTurnAfter(
      {
        agent,
        turnId: "t-1",
        outcome: {
          kind: "failed",
          error: { message: "Selected model is at capacity. Please try a different model." },
        },
      },
      api,
    );

    const pending = manager.listPending()[0]!;
    const result = await manager.retryNow(agent.id, pending.id, api);
    assert.equal(result.status, "sent");
    assert.equal(sentPrompts.length, 1);
    assert.equal(manager.listPending().length, 0);
    assert.equal(clock.activeTimerCount(), 0);

    // Schedule another and cancel manually
    await manager.onTurnAfter(
      {
        agent,
        turnId: "t-2",
        outcome: {
          kind: "failed",
          error: { message: "Selected model is at capacity. Please try a different model." },
        },
      },
      api,
    );
    const second = manager.listPending()[0]!;
    assert.equal(manager.cancel(agent.id, second.id), true);
    assert.equal(manager.listPending().length, 0);
    manager.dispose();
  });
});
