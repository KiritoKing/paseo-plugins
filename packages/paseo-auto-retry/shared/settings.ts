import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const DEFAULT_CONTINUE_PROMPT = "Continue where you left off.";
export const DEFAULT_BACKOFF_SECONDS = [5, 15, 45] as const;
export const MAX_RETRIES_MIN = 1;
export const MAX_RETRIES_MAX = 10;
export const BACKOFF_MIN_SECONDS = 1;
export const BACKOFF_MAX_SECONDS = 600;
export const MAX_PROMPT_LENGTH = 1000;
export const MAX_CUSTOM_RULES = 30;

export const CustomRuleSchema = z.object({
  id: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(80),
  pattern: z.string().trim().min(1).max(300),
  providers: z.array(z.string().trim().min(1).max(64)).max(16).default([]),
  enabled: z.boolean().default(true),
});

export type CustomRule = z.output<typeof CustomRuleSchema>;

export const BuiltinRulesSchema = z.object({
  codexCapacity: z.boolean().default(true),
  agyUserLocation: z.boolean().default(true),
  agyCapacity: z.boolean().default(true),
  transientOverloadAndDisconnect: z.boolean().default(true),
});

export type BuiltinRules = z.output<typeof BuiltinRulesSchema>;

export const AutoRetrySettingsSchema = z.object({
  enabled: z.boolean().default(true),
  maxRetries: z.number().int().min(MAX_RETRIES_MIN).max(MAX_RETRIES_MAX).default(3),
  backoffSeconds: z
    .array(z.number().int().min(BACKOFF_MIN_SECONDS).max(BACKOFF_MAX_SECONDS))
    .min(1)
    .max(MAX_RETRIES_MAX)
    .default([...DEFAULT_BACKOFF_SECONDS]),
  continuePrompt: z.string().trim().min(1).max(MAX_PROMPT_LENGTH).default(DEFAULT_CONTINUE_PROMPT),
  builtinRules: BuiltinRulesSchema.default(() => BuiltinRulesSchema.parse({})),
  customRules: z.array(CustomRuleSchema).max(MAX_CUSTOM_RULES).default([]),
});

export type AutoRetrySettings = z.output<typeof AutoRetrySettingsSchema>;
export const DEFAULT_AUTO_RETRY_SETTINGS: AutoRetrySettings = AutoRetrySettingsSchema.parse({});

export const autoRetrySettings = defineSettings({
  id: "auto-retry",
  scope: "host",
  version: 1,
  schema: AutoRetrySettingsSchema,
});

export function parseBackoffSecondsInput(raw: string): number[] | null {
  const parts = raw
    .split(/[,\s，]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0 || parts.length > MAX_RETRIES_MAX) {
    return null;
  }
  const values: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const value = Number.parseInt(part, 10);
    if (!Number.isInteger(value) || value < BACKOFF_MIN_SECONDS || value > BACKOFF_MAX_SECONDS) {
      return null;
    }
    values.push(value);
  }
  return values;
}

export function formatBackoffSeconds(values: readonly number[]): string {
  return values.join(", ");
}

export function parseProvidersInput(raw: string): string[] {
  const unique = new Set<string>();
  for (const token of raw.split(/[,\s，]+/)) {
    const trimmed = token.trim().toLowerCase();
    if (trimmed.length > 0) unique.add(trimmed);
  }
  return [...unique].slice(0, 16);
}

export function validateRegexPattern(pattern: string): string | null {
  const trimmed = pattern.trim();
  if (!trimmed) return "Regex pattern is required";
  if (trimmed.length > 300) return "Regex pattern cannot exceed 300 characters";
  try {
    new RegExp(trimmed, "i");
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "Invalid regular expression";
  }
}
