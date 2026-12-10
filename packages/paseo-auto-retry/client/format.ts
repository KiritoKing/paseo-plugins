import type { PendingRetry } from "../shared/rpc";

export function remainingSeconds(dueAt: string, nowMs: number): number {
  const target = Date.parse(dueAt);
  if (!Number.isFinite(target)) return 0;
  return Math.max(0, Math.ceil((target - nowMs) / 1000));
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return secs === 0 ? `${mins}m` : `${mins}m ${secs}s`;
}

export function formatPillLabel(item: PendingRetry, nowMs: number): string {
  if (item.state === "sending") {
    return `Retrying ${item.attempt}/${item.maxRetries}`;
  }
  const left = remainingSeconds(item.dueAt, nowMs);
  if (left <= 0) {
    return `Retry ${item.attempt}/${item.maxRetries}`;
  }
  return `Retry ${item.attempt}/${item.maxRetries} · ${formatDuration(left)}`;
}
