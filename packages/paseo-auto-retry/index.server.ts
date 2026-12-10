import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createRetryManager } from "./server/retry-manager";
import {
  cancelPendingRpc,
  listPendingRpc,
  pendingChangesSubscription,
  retryNowRpc,
} from "./shared/rpc";
import { autoRetrySettings } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  const settingsHandle = server.registerSettings(autoRetrySettings);

  let revision = 0;
  const listeners = new Set<(nextRevision: number) => void>();

  const notifyChange = () => {
    revision += 1;
    for (const listener of listeners) {
      listener(revision);
    }
  };

  const report = (label: string, error: unknown) => {
    console.error(
      `[paseo-auto-retry] ${label}:`,
      error instanceof Error ? error.message : String(error),
    );
  };

  const manager = createRetryManager({
    readSettings: async () => {
      try {
        const state = await settingsHandle.read();
        if (state.status === "ready") return state.values;
        console.error("[paseo-auto-retry] settings invalid:", state.error);
        return null;
      } catch (error) {
        report("settings read failed", error);
        return null;
      }
    },
    onChange: notifyChange,
  });

  const stops = [
    settingsHandle.subscribe((state) => {
      if (state.status === "ready") {
        manager.onSettingsUpdated(state.values);
      }
    }),
    server.addHook("agent.turn.before", async (event, { paseo }) => {
      manager.attach(paseo);
      manager.onTurnBefore(event.agent);
    }),
    server.addHook("agent.turn.after", async (event, { paseo }) => {
      manager.attach(paseo);
      void manager
        .onTurnAfter(event, paseo)
        .catch((error) => report("agent.turn.after failed", error));
    }),
    server.addHook("agent.archive.after", async (event, { paseo }) => {
      manager.attach(paseo);
      manager.onArchiveAfter(event.agent);
    }),
    server.addHook("agent.permission.before", async (event, { paseo }) => {
      manager.attach(paseo);
      manager.onPermissionBefore(event.agent);
    }),
  ];

  server.handle(pendingChangesSubscription, (_input, { paseo, push, signal }) => {
    manager.attach(paseo);
    const onRevision = (nextRevision: number) => {
      if (signal.aborted) return;
      void push({ revision: nextRevision }).catch((error) => report("push change failed", error));
    };
    listeners.add(onRevision);
    signal.addEventListener(
      "abort",
      () => {
        listeners.delete(onRevision);
      },
      { once: true },
    );
  });

  server.handle(listPendingRpc, (_input, { paseo }) => {
    manager.attach(paseo);
    return { items: manager.listPending() };
  });

  server.handle(retryNowRpc, async ({ agentId, id }, { paseo }) => {
    return manager.retryNow(agentId, id, paseo);
  });

  server.handle(cancelPendingRpc, ({ agentId, id }, { paseo }) => {
    manager.attach(paseo);
    return { canceled: manager.cancel(agentId, id) };
  });

  return async () => {
    for (const stop of stops) {
      await stop();
    }
    listeners.clear();
    manager.dispose();
  };
}
