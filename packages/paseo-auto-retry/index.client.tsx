import type { PluginClientContext } from "@getpaseo/plugin/client";
import { installComposerPills } from "./client/composer-pill";
import { RetryPillPopover } from "./client/pill-popover";
import { AutoRetrySettingsScreen } from "./client/settings-screen";
import { messages } from "./client/translations";

export default function contribute(client: PluginClientContext) {
  const removePills = installComposerPills(client, RetryPillPopover);
  const removeSettings = client.addSettingsScreen({
    id: "auto-retry",
    title: messages.message("settingsTitle"),
    icon: "RotateCcw",
    Component: AutoRetrySettingsScreen,
  });

  return async () => {
    removePills();
    await removeSettings();
  };
}
