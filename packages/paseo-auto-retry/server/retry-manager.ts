import { randomUUID } from "node:crypto";
import type {
  PluginHandlerContext,
  PluginHookAgent,
  PluginHookEvents,
} from "@getpaseo/plugin/server";
import type { PendingRetry } from "../shared/rpc";
import { type AutoRetrySettings, DEFAULT_AUTO_RETRY_SETTINGS } from "../shared/settings";
import { extractClosingAssistantText, matchRecoverableError } from "./matcher";

const JITTER_RATIO = 0.15;
const MIN_DELAY_MS = 1_000;
const AUTO_SEND_TURN_WINDOW_MS = 5_000;
const CLAUDE_PROVIDER_PATTERN = /(?:^|[/:_-])claude(?:$|[/:_-])|^claude$/i;

export type RetryPaseoApi = Pick<PluginHandlerContext["paseo"], "agents">;
export type TurnAfterEvent = PluginHookEvents["agent.turn.after"];

export interface RetryNowResult {
  status: "sent" | "not_found" | "already_sending" | "skipped" | "failed";
  reason?: string;
}

interface PendingEntry {
  data: PendingRetry;
  baselineLastUserMessageAt: string | null | undefined;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface RetryManagerOptions {
  readSettings: () => Promise<AutoRetrySettings | null>;
  now?: () => number;
  random?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
  onChange?: () => void;
  log?: (message: string) => void;
}

export function isEligibleMainSession(
  agent: Pick<PluginHookAgent, "background" | "parentAgentId">,
): boolean {
  if (agent.background) return false;
  if (agent.parentAgentId !== null) return false;
  return true;
}

export function computeBackoffDelayMs(
  attempt: number,
  backoffSeconds: readonly number[],
  random: () => number,
): number {
  const index = Math.max(0, Math.min(attempt - 1, backoffSeconds.length - 1));
  const baseSeconds = backoffSeconds[index] ?? 5;
  const jitterFactor = 1 + (random() * 2 - 1) * JITTER_RATIO;
  return Math.max(MIN_DELAY_MS, Math.round(baseSeconds * 1_000 * jitterFactor));
}

export function createRetryManager(options: RetryManagerOptions) {
  const now = options.now ?? (() => Date.now());
  const random = options.random ?? Math.random;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle));
  const notifyChange = options.onChange ?? (() => {});
  const log = options.log ?? ((message) => console.log(`[paseo-auto-retry] ${message}`));

  let paseo: RetryPaseoApi | null = null;
  let disposed = false;

  const pendingByAgent = new Map<string, PendingEntry>();
  const consecutiveFailures = new Map<string, number>();
  const inFlightSends = new Set<string>();
  const recentAutoSendAt = new Map<string, number>();

  function attach(api: RetryPaseoApi): void {
    paseo = api;
  }

  function clearEntry(agentId: string, expectedId?: string): boolean {
    const entry = pendingByAgent.get(agentId);
    if (!entry) return false;
    if (expectedId !== undefined && entry.data.id !== expectedId) return false;
    if (entry.timer !== null) {
      clearTimer(entry.timer);
      entry.timer = null;
    }
    pendingByAgent.delete(agentId);
    notifyChange();
    return true;
  }

  function listPending(): PendingRetry[] {
    return [...pendingByAgent.values()]
      .map((entry) => ({ ...entry.data }))
      .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
  }

  function cancel(agentId: string, expectedId?: string): boolean {
    const removed = clearEntry(agentId, expectedId);
    if (removed) {
      consecutiveFailures.delete(agentId);
      log(`Canceled pending retry for agent ${agentId}`);
    }
    return removed;
  }

  function cancelAll(reason: string): void {
    if (pendingByAgent.size === 0) return;
    for (const entry of pendingByAgent.values()) {
      if (entry.timer !== null) {
        clearTimer(entry.timer);
        entry.timer = null;
      }
    }
    pendingByAgent.clear();
    log(`Cleared all pending retries (${reason})`);
    notifyChange();
  }

  function onSettingsUpdated(settings: AutoRetrySettings | null): void {
    if (settings && !settings.enabled) {
      cancelAll("disabled in settings");
    }
  }

  function onTurnBefore(agent: Pick<PluginHookAgent, "id">): void {
    if (disposed) return;
    const agentId = agent.id;
    const entry = pendingByAgent.get(agentId);

    if (inFlightSends.has(agentId) || entry?.data.state === "sending") {
      return;
    }

    const lastSent = recentAutoSendAt.get(agentId);
    if (lastSent !== undefined && now() - lastSent <= AUTO_SEND_TURN_WINDOW_MS && !entry) {
      recentAutoSendAt.delete(agentId);
      return;
    }

    recentAutoSendAt.delete(agentId);
    consecutiveFailures.delete(agentId);
    if (entry) {
      clearEntry(agentId);
      log(`Canceled pending retry for agent ${agentId}: new turn started`);
    }
  }

  function onArchiveAfter(agent: Pick<PluginHookAgent, "id">): void {
    recentAutoSendAt.delete(agent.id);
    consecutiveFailures.delete(agent.id);
    clearEntry(agent.id);
  }

  function onPermissionBefore(agent: Pick<PluginHookAgent, "id">): void {
    const entry = pendingByAgent.get(agent.id);
    if (entry && entry.data.state === "scheduled") {
      clearEntry(agent.id);
      log(`Canceled pending retry for agent ${agent.id}: permission requested`);
    }
  }

  async function dispatch(
    agentId: string,
    id: string,
    mode: "auto" | "manual",
    overrideApi?: RetryPaseoApi,
  ): Promise<RetryNowResult> {
    if (disposed) return { status: "skipped", reason: "插件已停止" };

    const api = overrideApi ?? paseo;
    if (!api) return { status: "failed", reason: "Daemon 连接未就绪" };

    const entry = pendingByAgent.get(agentId);
    if (!entry || entry.data.id !== id) {
      return { status: "not_found" };
    }
    if (entry.data.state === "sending") {
      return { status: "already_sending" };
    }

    if (entry.timer !== null) {
      clearTimer(entry.timer);
      entry.timer = null;
    }

    const settings = (await options.readSettings()) ?? DEFAULT_AUTO_RETRY_SETTINGS;
    if (mode === "auto" && !settings.enabled) {
      clearEntry(agentId, id);
      return { status: "skipped", reason: "自动重试已关闭" };
    }

    entry.data = { ...entry.data, state: "sending" };
    inFlightSends.add(agentId);
    notifyChange();

    try {
      const handle = api.agents.ref(agentId);
      const refreshed = await handle.refresh();
      if (!refreshed) {
        clearEntry(agentId, id);
        consecutiveFailures.delete(agentId);
        return { status: "skipped", reason: "会话已不存在" };
      }

      const snapshot = refreshed.agent;
      if (snapshot.archivedAt) {
        clearEntry(agentId, id);
        consecutiveFailures.delete(agentId);
        return { status: "skipped", reason: "会话已归档" };
      }
      if (snapshot.status === "running" || snapshot.status === "initializing") {
        clearEntry(agentId, id);
        return { status: "skipped", reason: "会话正在运行中" };
      }
      if (
        (snapshot.pendingPermissions && snapshot.pendingPermissions.length > 0) ||
        snapshot.attentionReason === "permission"
      ) {
        clearEntry(agentId, id);
        return { status: "skipped", reason: "会话正在等待权限确认" };
      }
      if (
        mode === "auto" &&
        entry.baselineLastUserMessageAt !== undefined &&
        snapshot.lastUserMessageAt !== entry.baselineLastUserMessageAt
      ) {
        clearEntry(agentId, id);
        consecutiveFailures.delete(agentId);
        return { status: "skipped", reason: "检测到新的用户消息" };
      }

      recentAutoSendAt.set(agentId, now());
      await handle.send(settings.continuePrompt);
      consecutiveFailures.set(agentId, entry.data.attempt);
      clearEntry(agentId, id);
      log(
        `Sent ${mode} retry #${entry.data.attempt}/${entry.data.maxRetries} for agent ${agentId} (${entry.data.ruleId})`,
      );
      return { status: "sent" };
    } catch (error) {
      recentAutoSendAt.delete(agentId);
      clearEntry(agentId, id);
      const reason = error instanceof Error ? error.message : String(error);
      log(`Failed to send retry for agent ${agentId}: ${reason}`);
      return { status: "failed", reason };
    } finally {
      inFlightSends.delete(agentId);
    }
  }

  async function onTurnAfter(event: TurnAfterEvent, api: RetryPaseoApi): Promise<void> {
    if (disposed) return;
    attach(api);

    if (!isEligibleMainSession(event.agent)) {
      return;
    }

    const agentId = event.agent.id;
    const settings = await options.readSettings();
    if (!settings) {
      return;
    }

    if (event.outcome.kind === "canceled") {
      consecutiveFailures.delete(agentId);
      clearEntry(agentId);
      return;
    }

    let closingAssistantText: string | undefined;
    if (
      event.outcome.kind === "completed" &&
      settings.enabled &&
      settings.builtinRules.transientOverloadAndDisconnect &&
      CLAUDE_PROVIDER_PATTERN.test(event.agent.provider)
    ) {
      try {
        const page = await api.agents
          .ref(agentId)
          .timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
        const entries =
          event.turnId !== null
            ? page.entries.filter((entry) => entry.turnId === event.turnId)
            : page.entries;
        closingAssistantText = extractClosingAssistantText(entries.map((entry) => entry.item));
      } catch (error) {
        log(`Could not inspect tail timeline for agent ${agentId}: ${String(error)}`);
      }
    }

    const match = matchRecoverableError({
      provider: event.agent.provider,
      outcome: event.outcome,
      closingAssistantText,
      settings,
    });

    if (!match) {
      if (event.outcome.kind === "completed" || event.outcome.kind === "failed") {
        consecutiveFailures.delete(agentId);
        clearEntry(agentId);
      }
      return;
    }

    const prevAttempts = consecutiveFailures.get(agentId) ?? 0;
    if (prevAttempts >= settings.maxRetries) {
      clearEntry(agentId);
      log(
        `Agent ${agentId} reached max retries (${settings.maxRetries}) for ${match.ruleId}; stopping auto-retry`,
      );
      return;
    }

    let baselineLastUserMessageAt: string | null | undefined;
    try {
      const refreshed = await api.agents.ref(agentId).refresh();
      if (!refreshed) return;
      if (refreshed.agent.archivedAt) return;
      if (refreshed.agent.status === "running" || refreshed.agent.status === "initializing") return;
      if (
        (refreshed.agent.pendingPermissions && refreshed.agent.pendingPermissions.length > 0) ||
        refreshed.agent.attentionReason === "permission"
      ) {
        return;
      }
      baselineLastUserMessageAt = refreshed.agent.lastUserMessageAt;
    } catch {
      baselineLastUserMessageAt = undefined;
    }

    if (disposed) return;

    const attempt = prevAttempts + 1;
    const delayMs = computeBackoffDelayMs(attempt, settings.backoffSeconds, random);
    const id = randomUUID();
    const dueAt = new Date(now() + delayMs).toISOString();

    // Replace any previous pending timer for this agent.
    clearEntry(agentId);

    const pending: PendingRetry = {
      id,
      agentId,
      workspaceId: event.agent.workspaceId,
      provider: event.agent.provider,
      ruleId: match.ruleId,
      ruleLabel: match.ruleLabel,
      errorSummary: match.errorSummary,
      attempt,
      maxRetries: settings.maxRetries,
      dueAt,
      state: "scheduled",
    };

    const timer = setTimer(() => {
      void dispatch(agentId, id, "auto");
    }, delayMs);
    (timer as { unref?: () => void }).unref?.();

    pendingByAgent.set(agentId, {
      data: pending,
      baselineLastUserMessageAt,
      timer,
    });

    log(
      `Scheduled retry #${attempt}/${settings.maxRetries} for agent ${agentId} in ${Math.round(delayMs / 1000)}s (${match.ruleId})`,
    );
    notifyChange();
  }

  async function retryNow(
    agentId: string,
    id: string,
    api?: RetryPaseoApi,
  ): Promise<RetryNowResult> {
    if (api) attach(api);
    return dispatch(agentId, id, "manual", api);
  }

  function dispose(): void {
    disposed = true;
    for (const entry of pendingByAgent.values()) {
      if (entry.timer !== null) {
        clearTimer(entry.timer);
      }
    }
    pendingByAgent.clear();
    consecutiveFailures.clear();
    inFlightSends.clear();
    recentAutoSendAt.clear();
  }

  return {
    attach,
    listPending,
    cancel,
    retryNow,
    onSettingsUpdated,
    onTurnBefore,
    onTurnAfter,
    onArchiveAfter,
    onPermissionBefore,
    dispose,
  };
}
