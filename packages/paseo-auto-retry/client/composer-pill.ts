import type {
  PluginButtonContentProps,
  PluginButtonRegistration,
  PluginClientContext,
  PluginSubscriptionHandle,
  PluginText,
} from "@getpaseo/plugin/client";
import type { ComponentType } from "react";
import { listPendingRpc, type PendingRetry, pendingChangesSubscription } from "../shared/rpc";
import { formatDuration, remainingSeconds } from "./format";
import { messages } from "./translations";

const RECONNECT_DELAYS_MS = [3_000, 10_000, 30_000];
const FALLBACK_POLL_MS = 60_000;
const COUNTDOWN_TICK_MS = 1_000;

interface RegisteredPill {
  workspaceId: string;
  item: PendingRetry;
  labelKey: string;
  registration: PluginButtonRegistration<PluginText>;
}

function buildPillLabel(item: PendingRetry, nowMs: number): { key: string; label: PluginText } {
  if (item.state === "sending") {
    return {
      key: `sending:${item.attempt}/${item.maxRetries}`,
      label: messages.message("pillSending", {
        attempt: item.attempt,
        maxRetries: item.maxRetries,
      }),
    };
  }
  const left = remainingSeconds(item.dueAt, nowMs);
  if (left <= 0) {
    return {
      key: `imminent:${item.attempt}/${item.maxRetries}`,
      label: messages.message("pillImminent", {
        attempt: item.attempt,
        maxRetries: item.maxRetries,
      }),
    };
  }
  const duration = formatDuration(left);
  return {
    key: `countdown:${item.attempt}/${item.maxRetries}:${duration}`,
    label: messages.message("pillCountdown", {
      attempt: item.attempt,
      maxRetries: item.maxRetries,
      duration,
    }),
  };
}

export function installComposerPills(
  client: PluginClientContext,
  Content: ComponentType<PluginButtonContentProps>,
): () => void {
  const pills = new Map<string, RegisteredPill>();
  let stopped = false;
  let loading = false;
  let dirty = false;
  let subscription: PluginSubscriptionHandle | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let countdownTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectAttempt = 0;

  function syncCountdownTimer(): void {
    if (stopped || pills.size === 0) {
      if (countdownTimer !== null) {
        clearInterval(countdownTimer);
        countdownTimer = null;
      }
      return;
    }
    if (countdownTimer !== null) return;
    countdownTimer = setInterval(() => {
      const nowMs = Date.now();
      for (const entry of pills.values()) {
        const next = buildPillLabel(entry.item, nowMs);
        if (next.key !== entry.labelKey) {
          entry.registration.update({ label: next.label });
          entry.labelKey = next.key;
        }
      }
    }, COUNTDOWN_TICK_MS);
  }

  function applyItems(items: readonly PendingRetry[]): void {
    const nowMs = Date.now();
    const activeIds = new Set<string>();

    for (const item of items) {
      if (!item.workspaceId) continue;
      activeIds.add(item.agentId);
      const next = buildPillLabel(item, nowMs);
      const existing = pills.get(item.agentId);

      if (existing && existing.workspaceId !== item.workspaceId) {
        existing.registration.remove();
        pills.delete(item.agentId);
      }

      const current = pills.get(item.agentId);
      if (current) {
        current.item = item;
        if (current.labelKey !== next.key) {
          current.registration.update({ label: next.label });
          current.labelKey = next.key;
        }
      } else {
        const registration = client.addComposerPill({
          id: `auto-retry-${item.agentId}`,
          workspaceId: item.workspaceId,
          agentId: item.agentId,
          button: {
            title: messages.message("pillTitle"),
            label: next.label,
            icon: "RotateCcw",
            behavior: { kind: "popover", Content },
          },
        });
        pills.set(item.agentId, {
          workspaceId: item.workspaceId,
          item,
          labelKey: next.key,
          registration,
        });
      }
    }

    for (const [agentId, entry] of pills) {
      if (!activeIds.has(agentId)) {
        entry.registration.remove();
        pills.delete(agentId);
      }
    }

    syncCountdownTimer();
  }

  async function refresh(invalidate = false): Promise<void> {
    if (stopped) return;
    if (loading) {
      dirty = dirty || invalidate;
      return;
    }
    loading = true;
    try {
      const { items } = await client.rpc(listPendingRpc, {});
      if (stopped || dirty) return;
      applyItems(items);
    } catch {
      // Retain existing pills until next successful sync.
    } finally {
      loading = false;
      if (dirty && !stopped) {
        dirty = false;
        void refresh();
      }
    }
  }

  function scheduleReconnect(): void {
    if (stopped || reconnectTimer !== null) return;
    const delay = RECONNECT_DELAYS_MS[Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)]!;
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  }

  function connect(): void {
    if (stopped) return;
    const next = client.subscribe(
      pendingChangesSubscription,
      {},
      () => {
        void refresh(true);
      },
      {
        onClosed: () => {
          void refresh(true);
          scheduleReconnect();
        },
      },
    );
    subscription = next;
    next.ready.then(
      () => {
        reconnectAttempt = 0;
        if (!stopped) void refresh(true);
      },
      () => {
        scheduleReconnect();
      },
    );
  }

  connect();
  const fallbackPoll = setInterval(() => {
    void refresh();
  }, FALLBACK_POLL_MS);
  void refresh();

  return () => {
    stopped = true;
    clearInterval(fallbackPoll);
    if (countdownTimer !== null) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    void subscription?.release();
    for (const entry of pills.values()) {
      entry.registration.remove();
    }
    pills.clear();
  };
}
