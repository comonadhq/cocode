import type { RelayClientDeviceRecord } from "@cocode/contracts/relay";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

const NOTIFICATION_PREFERENCES = [
  ["notifyOnApproval", msg("approvals")],
  ["notifyOnInput", msg("input requests")],
  ["notifyOnCompletion", msg("completions")],
  ["notifyOnFailure", msg("failures")],
] as const satisfies ReadonlyArray<
  readonly [keyof RelayClientDeviceRecord["notifications"], string]
>;

export function mobileClientPlatformLabel(device: RelayClientDeviceRecord): string {
  const platform =
    device.platform === "android"
      ? "Android"
      : device.iosMajorVersion === null
        ? "iOS"
        : `iOS ${device.iosMajorVersion}`;
  return `${platform}${device.appVersion ? ` · CoCode ${device.appVersion}` : ""}`;
}

export function mobileClientNotificationDetail(
  device: RelayClientDeviceRecord,
  resolve: MessageResolver = mSource,
): string {
  if (!device.notifications.enabled) {
    return resolve(msg("Push notifications are disabled on this device."));
  }

  const enabledPreferences = NOTIFICATION_PREFERENCES.flatMap(([preference, label]) =>
    device.notifications[preference] ? [resolve(label)] : [],
  );
  return enabledPreferences.length > 0
    ? resolve(msg`Alerts enabled for ${{ alerts: enabledPreferences.join(", ") }}.`)
    : resolve(msg("Push notifications are enabled, but no alert types are selected."));
}
