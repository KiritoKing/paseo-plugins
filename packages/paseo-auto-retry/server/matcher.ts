import type { PluginTurnOutcome } from "@getpaseo/plugin/server";
import type { AutoRetrySettings, CustomRule } from "../shared/settings";

export interface TimelineItemLike {
  readonly type: string;
  readonly text?: unknown;
}

export interface ErrorMatch {
  ruleId: string;
  ruleLabel: string;
  errorSummary: string;
}

export interface MatchErrorInput {
  provider: string;
  outcome: PluginTurnOutcome;
  closingAssistantText?: string;
  settings: AutoRetrySettings;
}

/**
 * Hard exclusions that should never be auto-retried, even if a rule pattern is broad.
 * Carefully keeps AGY's `FAILED_PRECONDITION (code 400): User location is not supported for the API use.` eligible.
 */
const HARD_EXCLUDED_PATTERN =
  /context[ _-](?:length|window)|(?:prompt|input) is too long|maximum context|too many (?:input )?tokens|insufficient[_ ]quota|credit[_ ]balance|billing|payment required|prepaid|prepay|insufficient (?:funds|credits)|out of (?:usage )?credits|hit your (?:weekly |5[- ]hour |usage )?limit|authentication|unauthorized|invalid[_ ]api[_ ]key|invalid[_ ]token|expired[_ ]token|permission[_ ]denied|\b(?:401|403)\b/i;

const CLAUDE_PROVIDER_PATTERN = /(?:^|[/:_-])claude(?:$|[/:_-])|^claude$/i;

const CODEX_CAPACITY_PATTERN = /selected model is at capacity|model is at capacity/i;

const AGY_USER_LOCATION_PATTERN = /user location is not supported(?: for the api use)?/i;

const AGY_CAPACITY_PATTERN =
  /\bMODEL_CAPACITY_EXHAUSTED\b|no capacity available for model|(?:agent executor error:.*error\s*503|UNAVAILABLE\s*\(code\s*503\)).*(?:capacity|overloaded|exhausted|unavailable)/is;

const CLAUDE_OVERLOAD_MESSAGE_PATTERN =
  /^API Error: (?:529\b|Repeated 529 Overloaded errors\b|.*"type"\s*:\s*"overloaded_error")/s;

const TRANSIENT_OVERLOAD_OR_DISCONNECT_PATTERN =
  /\boverloaded_error\b|overloaded\b|\b529\b|\b502\b.*\bbad gateway\b|\b503\b.*\bservice unavailable\b|\b504\b.*\bgateway timeout\b|\bbad gateway\b|\bservice unavailable\b|\bgateway timeout\b|stream disconnected|connection reset(?: by peer)?|\bECONNRESET\b|\bETIMEDOUT\b|\bECONNABORTED\b|socket hang up|unexpected eof|upstream connect error/i;

function normalizeText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

export function summarizeError(raw: string, maxLength = 220): string {
  const clean = normalizeText(raw);
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, maxLength - 1)}…`;
}

function matchesProviderFilter(provider: string, filters: readonly string[]): boolean {
  if (filters.length === 0) return true;
  const normalized = provider.trim().toLowerCase();
  return filters.some((filter) => {
    const token = filter.trim().toLowerCase();
    return token.length > 0 && (normalized === token || normalized.includes(token));
  });
}

function matchCustomRules(
  provider: string,
  combinedText: string,
  rules: readonly CustomRule[],
): ErrorMatch | null {
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (!matchesProviderFilter(provider, rule.providers)) continue;
    let regex: RegExp;
    try {
      regex = new RegExp(rule.pattern, "i");
    } catch {
      continue;
    }
    if (regex.test(combinedText)) {
      return {
        ruleId: `custom:${rule.id}`,
        ruleLabel: rule.label,
        errorSummary: summarizeError(combinedText),
      };
    }
  }
  return null;
}

export function matchRecoverableError(input: MatchErrorInput): ErrorMatch | null {
  const { provider, outcome, settings } = input;
  if (!settings.enabled) return null;
  if (outcome.kind === "canceled") return null;

  if (outcome.kind === "completed") {
    // Claude Code occasionally concludes a turn as "completed" while emitting a short final API Error 529 line.
    if (
      settings.builtinRules.transientOverloadAndDisconnect &&
      CLAUDE_PROVIDER_PATTERN.test(provider)
    ) {
      const closing = (input.closingAssistantText ?? "").trim();
      if (
        closing.length > 0 &&
        closing.length <= 300 &&
        !HARD_EXCLUDED_PATTERN.test(closing) &&
        CLAUDE_OVERLOAD_MESSAGE_PATTERN.test(closing)
      ) {
        return {
          ruleId: "builtin:claude-overload",
          ruleLabel: "Claude 529 overload",
          errorSummary: summarizeError(closing),
        };
      }
    }
    return null;
  }

  const code = (outcome.error.code ?? "").trim();
  const message = outcome.error.message.trim();
  const combined = code ? `${code}: ${message}` : message;
  if (!combined) return null;
  if (HARD_EXCLUDED_PATTERN.test(combined)) return null;

  const { builtinRules } = settings;

  if (builtinRules.codexCapacity && CODEX_CAPACITY_PATTERN.test(combined)) {
    return {
      ruleId: "builtin:codex-capacity",
      ruleLabel: "Codex model capacity",
      errorSummary: summarizeError(message || code),
    };
  }

  if (builtinRules.agyUserLocation && AGY_USER_LOCATION_PATTERN.test(combined)) {
    return {
      ruleId: "builtin:agy-user-location",
      ruleLabel: "Antigravity user location",
      errorSummary: summarizeError(message || code),
    };
  }

  if (
    builtinRules.agyCapacity &&
    (code === "MODEL_CAPACITY_EXHAUSTED" || AGY_CAPACITY_PATTERN.test(combined))
  ) {
    return {
      ruleId: "builtin:agy-capacity",
      ruleLabel: "Antigravity model capacity (503)",
      errorSummary: summarizeError(message || code),
    };
  }

  if (builtinRules.transientOverloadAndDisconnect) {
    if (
      CLAUDE_PROVIDER_PATTERN.test(provider) &&
      (code === "overloaded_error" || CLAUDE_OVERLOAD_MESSAGE_PATTERN.test(message))
    ) {
      return {
        ruleId: "builtin:claude-overload",
        ruleLabel: "Claude 529 overload",
        errorSummary: summarizeError(message || code),
      };
    }

    if (TRANSIENT_OVERLOAD_OR_DISCONNECT_PATTERN.test(combined)) {
      return {
        ruleId: "builtin:transient-overload",
        ruleLabel: "Transient overload / disconnect",
        errorSummary: summarizeError(message || code),
      };
    }
  }

  return matchCustomRules(provider, combined, settings.customRules);
}

/**
 * Extracts trailing assistant message text from a turn's timeline items after the last user message.
 */
export function extractClosingAssistantText(items: readonly TimelineItemLike[]): string {
  let lastAssistant = "";
  for (const item of items) {
    if (item.type === "user_message") {
      lastAssistant = "";
    } else if (item.type === "assistant_message" && typeof item.text === "string") {
      lastAssistant = item.text;
    } else if (item.type === "tool_call") {
      lastAssistant = "";
    }
  }
  return lastAssistant.trim();
}
