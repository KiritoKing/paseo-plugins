import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const PendingRetrySchema = z.object({
  id: z.string().min(1),
  agentId: z.string().min(1),
  workspaceId: z.string().nullable(),
  provider: z.string().min(1),
  ruleId: z.string().min(1),
  ruleLabel: z.string().min(1),
  errorSummary: z.string(),
  attempt: z.number().int().min(1),
  maxRetries: z.number().int().min(1),
  dueAt: z.string().min(1),
  state: z.enum(["scheduled", "sending"]),
});

export type PendingRetry = z.output<typeof PendingRetrySchema>;

export const listPendingRpc = defineRpc({
  name: "auto-retry.pending.list",
  input: z.object({}),
  output: z.object({
    items: z.array(PendingRetrySchema),
  }),
});

export const retryNowRpc = defineRpc({
  name: "auto-retry.pending.retry_now",
  input: z.object({
    agentId: z.string().min(1),
    id: z.string().min(1),
  }),
  output: z.object({
    status: z.enum(["sent", "not_found", "already_sending", "skipped", "failed"]),
    reason: z.string().optional(),
  }),
});

export const cancelPendingRpc = defineRpc({
  name: "auto-retry.pending.cancel",
  input: z.object({
    agentId: z.string().min(1),
    id: z.string().min(1).optional(),
  }),
  output: z.object({
    canceled: z.boolean(),
  }),
});

export const pendingChangesSubscription = defineSubscription({
  name: "auto-retry.pending.changes",
  input: z.object({}),
  event: z.object({
    revision: z.number().int().nonnegative(),
  }),
});
