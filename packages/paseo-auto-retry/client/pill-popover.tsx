import {
  type PluginButtonContentProps,
  useRpc,
  useSubscription,
  useTranslation,
} from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import {
  cancelPendingRpc,
  listPendingRpc,
  type PendingRetry,
  pendingChangesSubscription,
  retryNowRpc,
} from "../shared/rpc";
import { formatDuration, remainingSeconds } from "./format";
import { messages, ruleLabelKey } from "./translations";

export function RetryPillPopover(props: PluginButtonContentProps) {
  if (props.context !== "agent") return null;
  return <AgentRetryPopover {...props} agentId={props.agentId} />;
}

function AgentRetryPopover({
  agentId,
  host,
  theme,
  layout,
  close,
}: PluginButtonContentProps & { agentId: string }) {
  const { t } = useTranslation(messages);
  const listPending = useRpc(listPendingRpc);
  const retryNow = useRpc(retryNowRpc);
  const cancelPending = useRpc(cancelPendingRpc);
  const queryClient = useQueryClient();
  const toast = useToast();

  const queryKey = useMemo(() => ["paseo-auto-retry", "pending", host.id], [host.id]);

  const query = useQuery({
    queryKey,
    queryFn: async () => (await listPending({})).items,
    refetchInterval: 30_000,
  });

  useSubscription(pendingChangesSubscription, {}, () => {
    void queryClient.invalidateQueries({ queryKey });
  });

  const item = query.data?.find((entry) => entry.agentId === agentId) ?? null;

  const [nowMs, setNowMs] = useState(Date.now);
  useEffect(() => {
    if (!item || item.state === "sending") return;
    const timer = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [item]);

  const retryMutation = useMutation({
    mutationFn: (target: PendingRetry) => retryNow({ agentId: target.agentId, id: target.id }),
    onSuccess: (result) => {
      if (result.status === "sent") {
        toast.show(t("toastSent"), { variant: "success" });
        close();
      } else if (result.status === "already_sending") {
        toast.show(t("toastSending"), { variant: "info" });
      } else if (result.status === "not_found") {
        toast.show(t("toastFinished"), { variant: "info" });
        close();
      } else {
        toast.error(result.reason ?? t("toastRetryFailed"));
      }
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : t("toastRetryFailed"));
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });

  const cancelMutation = useMutation({
    mutationFn: (target: PendingRetry) => cancelPending({ agentId: target.agentId, id: target.id }),
    onSuccess: (result) => {
      if (result.canceled) {
        toast.show(t("toastCanceled"));
      }
      close();
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : t("toastCancelFailed"));
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });

  const { colors } = theme;
  const padding = layout.compact ? 14 : 16;
  const busy = retryMutation.isPending || cancelMutation.isPending || item?.state === "sending";

  const styles = useMemo(
    () => ({
      container: {
        padding,
        gap: 12,
        minWidth: layout.compact ? 260 : 300,
        maxWidth: 360,
        backgroundColor: colors.surface0,
      },
      header: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        gap: 8,
      },
      titleRow: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 8,
        flex: 1,
      },
      title: {
        color: colors.foreground,
        fontSize: 14,
        fontWeight: "600" as const,
      },
      badge: {
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 999,
        backgroundColor: colors.surface2,
      },
      badgeText: {
        color: colors.foreground,
        fontSize: 12,
        fontWeight: "500" as const,
      },
      countdown: {
        color: colors.foreground,
        fontSize: 13,
      },
      errorBox: {
        padding: 10,
        borderRadius: 8,
        backgroundColor: colors.surface1,
        borderWidth: 1,
        borderColor: colors.border,
      },
      errorText: {
        color: colors.foregroundMuted,
        fontSize: 12,
        lineHeight: 17,
      },
      actions: {
        flexDirection: "row" as const,
        gap: 8,
      },
      primaryButton: {
        flex: 1,
        paddingVertical: 9,
        paddingHorizontal: 12,
        borderRadius: 8,
        backgroundColor: colors.accent,
        alignItems: "center" as const,
        justifyContent: "center" as const,
      },
      primaryButtonText: {
        color: colors.accentForeground,
        fontSize: 13,
        fontWeight: "600" as const,
      },
      secondaryButton: {
        flex: 1,
        paddingVertical: 9,
        paddingHorizontal: 12,
        borderRadius: 8,
        backgroundColor: colors.surface1,
        borderWidth: 1,
        borderColor: colors.border,
        alignItems: "center" as const,
        justifyContent: "center" as const,
      },
      secondaryButtonText: {
        color: colors.statusDanger,
        fontSize: 13,
        fontWeight: "500" as const,
      },
      emptyText: {
        color: colors.foregroundMuted,
        fontSize: 13,
      },
    }),
    [colors, layout.compact, padding],
  );

  if (query.isLoading) {
    return (
      <View style={styles.container}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }

  if (!item) {
    return (
      <View style={styles.container}>
        <Text style={styles.emptyText}>{t("popoverEmpty")}</Text>
      </View>
    );
  }

  const secondsLeft = remainingSeconds(item.dueAt, nowMs);
  const statusLine =
    item.state === "sending"
      ? t("popoverSending")
      : secondsLeft > 0
        ? t("popoverCountdown", { duration: formatDuration(secondsLeft) })
        : t("popoverImminent");

  const labelKey = ruleLabelKey(item.ruleId);
  const displayRuleLabel = labelKey ? t(labelKey) : item.ruleLabel;

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Icon name="RotateCcw" size={16} color={colors.accent} />
          <Text style={styles.title} numberOfLines={1}>
            {displayRuleLabel}
          </Text>
        </View>
        <View style={styles.badge}>
          <Text style={styles.badgeText}>
            {item.attempt}/{item.maxRetries}
          </Text>
        </View>
      </View>

      <Text style={styles.countdown}>{statusLine}</Text>

      {item.errorSummary ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText} numberOfLines={3}>
            {item.errorSummary}
          </Text>
        </View>
      ) : null}

      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("retryNow")}
          disabled={busy}
          onPress={() => retryMutation.mutate(item)}
          style={[styles.primaryButton, busy ? { opacity: 0.5 } : null]}
        >
          <Text style={styles.primaryButtonText}>{t("retryNow")}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("cancel")}
          disabled={busy}
          onPress={() => cancelMutation.mutate(item)}
          style={[styles.secondaryButton, busy ? { opacity: 0.5 } : null]}
        >
          <Text style={styles.secondaryButtonText}>{t("cancel")}</Text>
        </Pressable>
      </View>
    </View>
  );
}
