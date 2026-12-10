import { type PluginSurfaceProps, useSettings, useTranslation } from "@getpaseo/plugin/client";
import {
  Loading,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  type SettingsInputHandle,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type AutoRetrySettings,
  autoRetrySettings,
  type CustomRule,
  formatBackoffSeconds,
  MAX_CUSTOM_RULES,
  MAX_RETRIES_MAX,
  MAX_RETRIES_MIN,
  parseBackoffSecondsInput,
  parseProvidersInput,
  validateRegexPattern,
} from "../shared/settings";
import { messages } from "./translations";

export function AutoRetrySettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const { t } = useTranslation(messages);
  const settings = useSettings(autoRetrySettings);
  const toast = useToast();
  const { colors } = theme;

  const [maxRetriesText, setMaxRetriesText] = useState("");
  const [backoffText, setBackoffText] = useState("");
  const [promptText, setPromptText] = useState("");
  const [strategyError, setStrategyError] = useState<string | null>(null);

  const [newRuleLabel, setNewRuleLabel] = useState("");
  const [newRulePattern, setNewRulePattern] = useState("");
  const [newRuleProviders, setNewRuleProviders] = useState("");
  const [newRuleError, setNewRuleError] = useState<string | null>(null);

  const maxRetriesRef = useRef<SettingsInputHandle>(null);
  const backoffRef = useRef<SettingsInputHandle>(null);
  const promptRef = useRef<SettingsInputHandle>(null);
  const labelRef = useRef<SettingsInputHandle>(null);
  const patternRef = useRef<SettingsInputHandle>(null);
  const providersRef = useRef<SettingsInputHandle>(null);

  const lastSyncedRevisionRef = useRef<string | null>(null);
  const readyValues = settings.status === "ready" ? settings.values : null;
  const readyRevision = settings.status === "ready" ? settings.revision : null;

  useEffect(() => {
    if (!readyValues || !readyRevision) return;
    if (lastSyncedRevisionRef.current === readyRevision) return;
    lastSyncedRevisionRef.current = readyRevision;
    const nextMax = String(readyValues.maxRetries);
    const nextBackoff = formatBackoffSeconds(readyValues.backoffSeconds);
    const nextPrompt = readyValues.continuePrompt;
    setMaxRetriesText(nextMax);
    setBackoffText(nextBackoff);
    setPromptText(nextPrompt);
    maxRetriesRef.current?.replaceText(nextMax);
    backoffRef.current?.replaceText(nextBackoff);
    promptRef.current?.replaceText(nextPrompt);
  }, [readyRevision, readyValues]);

  const styles = useMemo(
    () => ({
      scroll: {
        flex: 1,
        backgroundColor: colors.surface0,
      },
      content: {
        padding: layout.compact ? 16 : 24,
        gap: 20,
      },
      ruleRowRight: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 8,
      },
      toggleButton: {
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
      },
      toggleButtonActive: {
        borderColor: colors.accent,
        backgroundColor: colors.accent,
      },
      toggleButtonText: {
        color: colors.foregroundMuted,
        fontSize: 12,
        fontWeight: "500" as const,
      },
      toggleButtonTextActive: {
        color: colors.accentForeground,
      },
      deleteButton: {
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 6,
        backgroundColor: colors.surface2,
      },
      deleteButtonText: {
        color: colors.statusDanger,
        fontSize: 12,
        fontWeight: "500" as const,
      },
    }),
    [colors, layout.compact],
  );

  if (settings.status === "loading") {
    return <Loading />;
  }

  if (settings.status === "error" || settings.status === "invalid") {
    return (
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
        <SettingsSection title={t("sectionConfigError")}>
          <SettingsCard>
            <SettingsRow label={t("errorDetailsLabel")} error={settings.error} />
            <SettingsAction
              label={t("resetAllLabel")}
              actionLabel={t("resetAction")}
              disabled={settings.saving}
              onPress={() => {
                void settings.reset().then((ok) => {
                  if (ok) toast.show(t("toastReset"), { variant: "success" });
                });
              }}
            />
          </SettingsCard>
        </SettingsSection>
      </ScrollView>
    );
  }

  const current = settings.values;
  const revision = settings.revision;

  async function saveNext(next: AutoRetrySettings, successMessage?: string): Promise<boolean> {
    const ok = await settings.save(next, revision);
    if (ok && successMessage) {
      toast.show(successMessage, { variant: "success" });
    } else if (!ok) {
      toast.error(settings.saveError ?? t("toastSaveFailed"));
    }
    return ok;
  }

  function handleSaveStrategy(): void {
    const parsedMax = Number.parseInt(maxRetriesText.trim(), 10);
    if (
      !/^\d+$/.test(maxRetriesText.trim()) ||
      parsedMax < MAX_RETRIES_MIN ||
      parsedMax > MAX_RETRIES_MAX
    ) {
      setStrategyError(t("errMaxRetries", { min: MAX_RETRIES_MIN, max: MAX_RETRIES_MAX }));
      return;
    }

    const parsedBackoff = parseBackoffSecondsInput(backoffText);
    if (!parsedBackoff) {
      setStrategyError(t("errBackoff"));
      return;
    }

    const trimmedPrompt = promptText.trim();
    if (!trimmedPrompt) {
      setStrategyError(t("errPromptEmpty"));
      return;
    }

    setStrategyError(null);
    void saveNext(
      {
        ...current,
        maxRetries: parsedMax,
        backoffSeconds: parsedBackoff,
        continuePrompt: trimmedPrompt,
      },
      t("toastPolicySaved"),
    );
  }

  function handleAddCustomRule(): void {
    const label = newRuleLabel.trim();
    const pattern = newRulePattern.trim();
    if (!label) {
      setNewRuleError(t("errRuleName"));
      return;
    }
    const patternError = validateRegexPattern(pattern);
    if (patternError) {
      setNewRuleError(t("errRulePattern", { detail: patternError }));
      return;
    }
    if (current.customRules.length >= MAX_CUSTOM_RULES) {
      setNewRuleError(t("errRuleLimit", { max: MAX_CUSTOM_RULES }));
      return;
    }

    const nextRule: CustomRule = {
      id: `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      label,
      pattern,
      providers: parseProvidersInput(newRuleProviders),
      enabled: true,
    };

    setNewRuleError(null);
    void saveNext(
      {
        ...current,
        customRules: [...current.customRules, nextRule],
      },
      t("toastRuleAdded"),
    ).then((ok) => {
      if (!ok) return;
      setNewRuleLabel("");
      setNewRulePattern("");
      setNewRuleProviders("");
      labelRef.current?.replaceText("");
      patternRef.current?.replaceText("");
      providersRef.current?.replaceText("");
    });
  }

  function handleToggleCustomRule(ruleId: string, enabled: boolean): void {
    void saveNext({
      ...current,
      customRules: current.customRules.map((rule) =>
        rule.id === ruleId ? { ...rule, enabled } : rule,
      ),
    });
  }

  function handleDeleteCustomRule(ruleId: string): void {
    void saveNext(
      {
        ...current,
        customRules: current.customRules.filter((rule) => rule.id !== ruleId),
      },
      t("toastRuleDeleted"),
    );
  }

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
      <SettingsSection title={t("sectionPolicy")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("enableLabel")}
            value={current.enabled}
            disabled={settings.saving}
            onValueChange={(enabled) => {
              void saveNext({ ...current, enabled });
            }}
          />
          <SettingsInput
            ref={maxRetriesRef}
            label={t("maxRetriesLabel")}
            initialValue={String(current.maxRetries)}
            placeholder="3"
            disabled={settings.saving}
            onChangeText={setMaxRetriesText}
          />
          <SettingsInput
            ref={backoffRef}
            label={t("backoffLabel")}
            initialValue={formatBackoffSeconds(current.backoffSeconds)}
            placeholder="5, 15, 45"
            disabled={settings.saving}
            onChangeText={setBackoffText}
          />
          <SettingsInput
            ref={promptRef}
            label={t("promptLabel")}
            initialValue={current.continuePrompt}
            placeholder={t("promptPlaceholder")}
            disabled={settings.saving}
            onChangeText={setPromptText}
          />
          <SettingsAction
            label={t("applyPolicyLabel")}
            actionLabel={settings.saving ? t("savingAction") : t("saveAction")}
            error={strategyError ?? settings.saveError}
            disabled={settings.saving}
            onPress={handleSaveStrategy}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("sectionBuiltin")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("ruleCodexCapacity")}
            value={current.builtinRules.codexCapacity}
            disabled={settings.saving}
            onValueChange={(codexCapacity) => {
              void saveNext({
                ...current,
                builtinRules: { ...current.builtinRules, codexCapacity },
              });
            }}
          />
          <SettingsSwitch
            label={t("ruleAgyLocation")}
            value={current.builtinRules.agyUserLocation}
            disabled={settings.saving}
            onValueChange={(agyUserLocation) => {
              void saveNext({
                ...current,
                builtinRules: { ...current.builtinRules, agyUserLocation },
              });
            }}
          />
          <SettingsSwitch
            label={t("ruleAgyCapacity")}
            value={current.builtinRules.agyCapacity}
            disabled={settings.saving}
            onValueChange={(agyCapacity) => {
              void saveNext({
                ...current,
                builtinRules: { ...current.builtinRules, agyCapacity },
              });
            }}
          />
          <SettingsSwitch
            label={t("ruleTransient")}
            value={current.builtinRules.transientOverloadAndDisconnect}
            disabled={settings.saving}
            onValueChange={(transientOverloadAndDisconnect) => {
              void saveNext({
                ...current,
                builtinRules: { ...current.builtinRules, transientOverloadAndDisconnect },
              });
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("sectionCustom")}>
        <SettingsCard>
          {current.customRules.length === 0 ? (
            <SettingsRow label={t("noCustomRules")} />
          ) : (
            current.customRules.map((rule) => (
              <SettingsRow
                key={rule.id}
                label={rule.label}
                hint={
                  rule.providers.length > 0
                    ? `/${rule.pattern}/i · ${rule.providers.join(", ")}`
                    : `/${rule.pattern}/i`
                }
              >
                <View style={styles.ruleRowRight}>
                  <Pressable
                    accessibilityRole="switch"
                    accessibilityState={{ checked: rule.enabled }}
                    accessibilityLabel={rule.label}
                    disabled={settings.saving}
                    onPress={() => handleToggleCustomRule(rule.id, !rule.enabled)}
                    style={[styles.toggleButton, rule.enabled ? styles.toggleButtonActive : null]}
                  >
                    <Text
                      style={[
                        styles.toggleButtonText,
                        rule.enabled ? styles.toggleButtonTextActive : null,
                      ]}
                    >
                      {rule.enabled ? t("enabledBadge") : t("disabledBadge")}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${t("deleteAction")} ${rule.label}`}
                    disabled={settings.saving}
                    onPress={() => handleDeleteCustomRule(rule.id)}
                    style={styles.deleteButton}
                  >
                    <Text style={styles.deleteButtonText}>{t("deleteAction")}</Text>
                  </Pressable>
                </View>
              </SettingsRow>
            ))
          )}
        </SettingsCard>

        <SettingsCard>
          <SettingsInput
            ref={labelRef}
            label={t("newRuleName")}
            placeholder={t("newRuleNamePlaceholder")}
            disabled={settings.saving}
            onChangeText={setNewRuleLabel}
          />
          <SettingsInput
            ref={patternRef}
            label={t("newRulePattern")}
            placeholder={t("newRulePatternPlaceholder")}
            disabled={settings.saving}
            onChangeText={setNewRulePattern}
          />
          <SettingsInput
            ref={providersRef}
            label={t("newRuleProviders")}
            placeholder={t("newRuleProvidersPlaceholder")}
            disabled={settings.saving}
            onChangeText={setNewRuleProviders}
          />
          <SettingsAction
            label={t("addRuleLabel")}
            actionLabel={t("addAction")}
            error={newRuleError}
            disabled={settings.saving}
            onPress={handleAddCustomRule}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("sectionReset")}>
        <SettingsCard>
          <SettingsAction
            label={t("resetAllLabel")}
            actionLabel={t("resetAction")}
            disabled={settings.saving}
            onPress={() => {
              void settings.reset().then((ok) => {
                if (ok) toast.show(t("toastReset"), { variant: "success" });
              });
            }}
          />
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}
