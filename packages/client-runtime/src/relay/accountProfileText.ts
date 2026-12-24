import { BRAND_HOST } from "@cocode/shared/brand";
import { POP_DIRECTIONAL_ISOLATE, textDirectionIsolate } from "@cocode/shared/textDirection";
import { msg, type M } from "gt-i18n";

import { type MarkedText, resolveMarkedText } from "../errors/translatable.ts";
import type { SignOutReach, SignOutResult } from "../googleSignIn.ts";
import { checkedAgo, formatRelativeTimeSentence } from "../relativeTime.ts";
import type {
  AlertType,
  ConnectView,
  PhoneRow,
  ProfileLink,
  ProfileView,
  RegisteredEnvironment,
} from "./accountProfile.ts";
import { relayOfflineReasonMessage } from "./errorPresentation.ts";

export type ProfileClient = "phone" | "browser" | "desktop";

export interface TitledText {
  readonly title: string;
  readonly detail: string | null;
}
export interface ConfirmText {
  readonly title: string;
  readonly body: ReadonlyArray<string>;
  readonly confirm: string;
}

type Presence = RegisteredEnvironment["presence"];

export function pageText(
  view: Exclude<ProfileView, { readonly kind: "signed-in" }>,
  resolve: M,
): TitledText {
  switch (view.kind) {
    case "unavailable":
      return view.reason === "not-configured"
        ? {
            title: resolve(msg("CoCode Connect is not set up")),
            detail: resolve(msg("This build has no CoCode Connect.")),
          }
        : {
            title: resolve(msg("Your account does not work at this address")),
            detail: resolve(
              msg`Open CoCode in the desktop app, at localhost on the computer that runs it, or at ${{ host: BRAND_HOST }}.`,
            ),
          };
    case "checking":
      return {
        title: resolve(msg("Checking your sign-in")),
        detail: resolve(msg("This can take up to a minute on a poor connection.")),
      };
    case "unconfirmed":
      return {
        title: resolve(msg("CoCode cannot confirm your sign-in")),
        detail: resolve(
          msg(
            "The sign-in service did not answer. CoCode tries again when you are back online or return to the app.",
          ),
        ),
      };
    case "signed-out":
      return {
        title: resolve(msg("Sign in to CoCode Connect")),
        detail: resolve(
          msg(
            "See the environments and phones on your account, and reach your environments from any device.",
          ),
        ),
      };
  }
}

export function connectText(
  view: Exclude<ConnectView, { readonly kind: "open" }>,
  resolve: M,
): TitledText {
  switch (view.kind) {
    case "preparing":
      return { title: resolve(msg("Preparing your account")), detail: null };
    case "not-prepared":
      return {
        title: resolve(msg("Could not finish signing in on this device")),
        detail: resolve(msg("CoCode could not prepare this device for your account.")),
      };
    case "refused":
      return {
        title: resolve(msg("CoCode Connect did not accept this account")),
        detail: resolve(
          msg(
            "Try again. If this continues, sign out and use another account, or ask the person who runs this service.",
          ),
        ),
      };
  }
}

export function presenceWord(presence: Presence, resolve: M): string {
  switch (presence.kind) {
    case "connected-here":
      return resolve(msg("Connected"));
    case "not-checkable":
      return resolve(msg("Activity only"));
    case "checking":
      return resolve(msg("Checking"));
    case "online":
      return resolve(msg("Online"));
    case "offline":
      return resolve(msg("Offline"));
    case "unknown":
    case "check-failed":
      return resolve(msg("Unknown"));
  }
}

export function presenceTone(presence: Presence): "up" | "down" | "quiet" {
  switch (presence.kind) {
    case "connected-here":
    case "online":
      return "up";
    case "offline":
      return "down";
    case "not-checkable":
    case "checking":
    case "unknown":
    case "check-failed":
      return "quiet";
  }
}

/** The offline reason from the relay, or why the check failed. */
export function presenceNote(presence: Presence, resolve: M): string | null {
  if (presence.kind === "check-failed") return resolveMarkedText(presence.failure.text, resolve);
  return presence.kind === "offline" && presence.reason === "tunnel-removed"
    ? relayOfflineReasonMessage({ offlineReason: "tunnel_released" }, resolve)
    : null;
}

const OS_NAMES = {
  darwin: "macOS",
  linux: "Linux",
  windows: "Windows",
} as const satisfies Record<NonNullable<RegisteredEnvironment["os"]>, string>;

const versionLabel = (version: string | null) => (version === null ? [] : [`CoCode ${version}`]);

export function environmentFacts(
  row: RegisteredEnvironment,
  formatDate: (iso: string) => string | null,
  resolve: M,
): string {
  const date = formatDate(row.linkedAt);
  return [
    ...(row.os === null ? [] : [OS_NAMES[row.os]]),
    ...versionLabel(row.serverVersion),
    date === null ? resolve(msg("Link date unavailable")) : resolve(msg`Linked ${{ date }}`),
  ].join(" · ");
}

/** The oldest check of the rows that say online or offline. Null when there is none. */
export function checkedText(
  rows: ReadonlyArray<RegisteredEnvironment>,
  nowMs: number,
  resolve: M,
): string | null {
  const [oldest] = rows
    .flatMap(({ presence }) =>
      presence.kind === "online" || presence.kind === "offline" ? [presence.checkedAt] : [],
    )
    .sort((left, right) => Date.parse(left) - Date.parse(right));
  return oldest === undefined
    ? null
    : formatRelativeTimeSentence(oldest, checkedAgo, resolve, nowMs);
}

export function phoneSystem(phone: PhoneRow): string {
  const system =
    phone.platform === "android"
      ? "Android"
      : phone.iosMajorVersion === null
        ? "iOS"
        : `iOS ${phone.iosMajorVersion}`;
  return [system, ...versionLabel(phone.appVersion)].join(" · ");
}

const ALERT_NAMES = {
  approval: msg("approvals"),
  input: msg("input requests"),
  completion: msg("completions"),
  failure: msg("failures"),
} as const satisfies Record<AlertType, string>;

export function phoneAlerts({ alerts }: PhoneRow, resolve: M): string {
  switch (alerts.kind) {
    case "off":
      return resolve(msg("Notifications off"));
    case "none-selected":
      return resolve(msg("Notifications on, no alert type selected"));
    case "on":
      return resolve(
        msg`Alerts: ${{ alerts: alerts.types.map((type) => resolve(ALERT_NAMES[type])).join(", ") }}`,
      );
  }
}

export function phonesFooter(client: ProfileClient, resolve: M): string {
  return client === "phone"
    ? resolve(
        msg(
          "This list is for notifications only. To manage the devices that an environment trusts, open Environments, then the environment, then Connect devices.",
        ),
      )
    : resolve(msg("This list is for notifications only. Trusted devices are in Sharing & access."));
}

const JOIN_COMMAND = "cocode connect";
const SHELL_SAFE_WORD = /^[\w.+@-]+$/u;

export function joinCommand(email: string | null): string {
  if (email === null) return JOIN_COMMAND;
  const word = SHELL_SAFE_WORD.test(email) ? email : `'${email.replaceAll("'", "'\\''")}'`;
  return `${JOIN_COMMAND} --for ${word}`;
}

export function linkText(
  link: ProfileLink,
  client: ProfileClient,
  resolve: M,
): {
  readonly label: string;
  readonly detail: string | null;
} {
  switch (link) {
    case "environments":
      return {
        label: resolve(msg("Environments")),
        detail:
          client === "phone"
            ? resolve(msg("What this device connects to, and the devices each one trusts"))
            : resolve(msg("What this device connects to")),
      };
    case "access":
      return {
        label: resolve(msg("Sharing & access")),
        detail:
          client === "phone"
            ? resolve(msg("Pairing links and the clients each environment lets in"))
            : resolve(msg("Pairing links, clients and trusted devices")),
      };
    case "shared-context":
      return { label: resolve(msg("Shared context")), detail: null };
    case "usage":
      return {
        label: resolve(msg("Usage")),
        detail: resolve(msg("Counted by each environment, not by your account")),
      };
  }
}

function hostSpaceText(row: RegisteredEnvironment, resolve: M): string {
  if (row.link === "activity-only") {
    return resolve(msg("It stops sending agent activity to your account."));
  }
  if (row.presence.kind === "online") {
    return resolve(msg("Its tunnel is removed, and one host space becomes free."));
  }
  if (row.presence.kind === "offline" && row.presence.reason === "tunnel-removed") {
    return resolve(msg("Its tunnel was already removed, so this frees no host space."));
  }
  return resolve(
    msg("If it still has a tunnel, the tunnel is removed and its host space becomes free."),
  );
}

export function deregisterText(row: RegisteredEnvironment, resolve: M): ConfirmText {
  const name = `${textDirectionIsolate(row.name)}${row.name}${POP_DIRECTIONAL_ISOLATE}`;
  return {
    title: resolve(msg`Deregister “${{ name }}”?`),
    body: [
      resolve(
        msg(
          "It leaves your account, and CoCode Connect access to it ends. Connections that do not use CoCode Connect are not changed.",
        ),
      ),
      hostSpaceText(row, resolve),
      resolve(
        msg`To add it again, turn on CoCode Connect on that computer or run ${{ command: JOIN_COMMAND }} there.`,
      ),
    ],
    confirm: resolve(msg("Deregister")),
  };
}

const CLIENT_SIGN_OUT_TEXT = {
  phone: msg("Unsent drafts come back when you sign in again."),
  browser: msg("Command line tools that you approved from this browser can be signed out too."),
  desktop: msg("CoCode cannot download updates while you are signed out."),
} as const satisfies Record<ProfileClient, string>;

export function signOutText(reach: SignOutReach, client: ProfileClient, resolve: M): ConfirmText {
  const confirm = resolve(msg("Sign out"));
  switch (reach) {
    case "this-device":
      return {
        title: resolve(msg("Sign out on this device?")),
        body: [
          resolve(
            msg(
              "Environments that this device reaches only through CoCode Connect leave it. They keep running and stay on your account. Environments with another connection stay here.",
            ),
          ),
          resolve(CLIENT_SIGN_OUT_TEXT[client]),
        ],
        confirm,
      };
    case "other-devices":
      return {
        title: resolve(msg("Sign out other devices?")),
        body: [
          resolve(
            msg(
              "Each one loses CoCode Connect when its current session ends. Devices that you paired directly keep access. Remove those in Sharing & access. This does not stop notifications on the phones listed above.",
            ),
          ),
        ],
        confirm,
      };
  }
}

const STILL_SIGNED_IN = {
  "this-device": msg("You are still signed in."),
  "other-devices": msg("Other devices can still be signed in."),
} as const satisfies Record<SignOutReach, string>;

const SIGN_OUT_FAILURE = {
  unreachable: msg("CoCode could not reach the sign-in service."),
  other: msg("The sign-in service returned an error."),
} as const satisfies Record<Extract<SignOutResult, { readonly kind: "failed" }>["reason"], string>;

export function signOutFailedText(
  reach: SignOutReach,
  failure: Extract<SignOutResult, { readonly kind: "failed" }>,
  resolve: M,
): string {
  const text: MarkedText = [STILL_SIGNED_IN[reach], SIGN_OUT_FAILURE[failure.reason]];
  return resolveMarkedText(text, resolve);
}
