import type { RelayHostRequest } from "@cocode/contracts/relay";
import { BRAND_HOST } from "@cocode/shared/brand";
import { POP_DIRECTIONAL_ISOLATE, textDirectionIsolate } from "@cocode/shared/textDirection";
import { msg, part, select, type M } from "gt-i18n";

import { type MarkedText, resolveMarkedText } from "../errors/translatable.ts";
import type { SignOutReach, SignOutResult } from "../googleSignIn.ts";
import {
  checkedAgo,
  type ElapsedUnit,
  formatRelativeTimeSentence,
  requestedAgo,
} from "../relativeTime.ts";
import type {
  AlertType,
  ConnectView,
  PhoneRow,
  ProfileLink,
  ProfileView,
  RegisteredEnvironment,
  SharedContextHint,
} from "./accountProfile.ts";
import { relayOfflineReasonMessage } from "./errorPresentation.ts";
import { hostRequestObservedLabel } from "./managedRelayState.ts";

export type ProfileClient = "phone" | "browser" | "hosted-browser" | "desktop";

export interface TitledText {
  readonly title: string;
  readonly detail: string | null;
}
export interface ConfirmText {
  readonly title: string;
  readonly body: ReadonlyArray<string>;
  readonly confirm: string;
}

export interface TextPart {
  readonly text: string;
  readonly link: ProfileLink | null;
}

type Presence = RegisteredEnvironment["presence"];

export const PROFILE_LABELS = {
  page: {
    title: msg("Profile"),
    signIn: msg("Sign in"),
    retry: msg("Try again"),
    tryLater: msg("Try again in a moment."),
    refresh: msg("Refresh"),
    copy: msg("Copy"),
    copyTraceId: msg("Copy trace ID"),
    offline: msg("You are offline. This is what loaded last."),
  },
  identity: {
    signedIn: msg("Signed in"),
    signsInWithGoogle: msg("Signs in with Google"),
  },
  requests: {
    title: msg("Machines waiting to join"),
    compareCode: msg("Add it only if the machine shows this code."),
    keyMismatch: msg("This request's key does not match. Reject it."),
    approved: msg("Waiting for the machine to connect"),
    add: msg("Add machine"),
    addFailed: msg("Could not add machine"),
    reject: msg("Reject"),
    rejectFailed: msg("Could not reject machine"),
  },
  environments: {
    title: msg("Registered environments"),
    loading: msg("Loading your environments"),
    empty: msg("No environments yet"),
    runCommand: msg("Run this on the computer"),
    deregister: msg("Deregister"),
    deregistered: msg("Environment deregistered"),
    deregisterFailed: msg("Could not finish deregistering this environment"),
  },
  phones: {
    title: msg("Phones registered for notifications"),
    loading: msg("Loading your phones"),
    empty: msg("No phones yet. Install CoCode on your iPhone and sign in."),
    thisPhone: msg("This device"),
    pushOn: msg("Push on"),
    pushOff: msg("Push off"),
    liveActivitiesOn: msg("Live Activities on"),
    liveActivitiesOff: msg("Live Activities off"),
    registering: msg("Registering this device for notifications"),
    notRegistered: msg("This device is not registered for notifications."),
    registerFailed: msg("CoCode could not register this device for notifications."),
    registerAgain: msg("Register again"),
    remove: msg("Remove"),
    removed: msg("Phone removed"),
    removeFailed: msg("Could not remove this phone"),
  },
  links: { title: msg("Related settings") },
  signOut: {
    title: msg("Sign out"),
    thisDevice: msg("Sign out on this device"),
    otherDevices: msg("Sign out other devices"),
  },
} as const;

const LINK_LABELS = {
  environments: msg("Environments"),
  access: msg("Sharing & access"),
  "shared-context": msg("Shared context"),
  usage: msg("Usage"),
} as const satisfies Record<ProfileLink, string>;

const LINK_SLOT = "\uE000";

function linkedSentence(sentence: string, link: ProfileLink, resolve: M): ReadonlyArray<TextPart> {
  const [before = "", after = ""] = sentence.split(LINK_SLOT);
  return [
    { text: before, link: null },
    { text: resolve(LINK_LABELS[link]), link },
    { text: after, link: null },
  ];
}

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

const loadedAgo = ({ unit, count }: ElapsedUnit) =>
  msg`Could not refresh. This list is from ${select(
    { unit },
    {
      now: "less than a minute ago",
      minutes: part`${{ count }}m ago`,
      hours: part`${{ count }}h ago`,
      other: part`${{ count }}d ago`,
    },
  )}.`;

export function staleListText(loadedAt: number, nowMs: number, resolve: M): string {
  return formatRelativeTimeSentence(loadedAt, loadedAgo, resolve, nowMs);
}

const LINE_OR_ORDER_CHANGING = /[\p{Cc}\p{Zl}\p{Zp}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

const oneLine = (reported: string) => reported.replace(LINE_OR_ORDER_CHANGING, "");

export function requestOrigin(request: RelayHostRequest, resolve: M): ReadonlyArray<string> {
  const platform = oneLine(request.reported.platform);
  const arch = oneLine(request.reported.arch);
  const version = oneLine(request.reported.version);
  const observed = hostRequestObservedLabel(request);
  return [
    resolve(msg`Reported: ${{ platform }} ${{ arch }}, CoCode ${{ version }}`),
    ...(observed === null ? [] : [resolve(msg`Seen from ${{ observed }}`)]),
  ];
}

export function requestFacts(
  request: RelayHostRequest,
  nowMs: number,
  resolve: M,
): ReadonlyArray<string> {
  const requested = formatRelativeTimeSentence(request.createdAt, requestedAgo, resolve, nowMs);
  return [...requestOrigin(request, resolve), ...(requested === "" ? [] : [requested])];
}

export function environmentsNote(resolve: M): ReadonlyArray<TextPart> {
  return linkedSentence(
    resolve(
      msg`Registered to your account. What this device connects to is in ${{ page: LINK_SLOT }}.`,
    ),
    "environments",
    resolve,
  );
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

export function phoneUpdated(
  phone: Pick<PhoneRow, "updatedAt">,
  formatDate: (iso: string) => string | null,
  resolve: M,
): string {
  const time = formatDate(phone.updatedAt);
  return time === null
    ? resolve(msg("Update time unavailable"))
    : resolve(msg`Updated ${{ time }}`);
}

export function phonesFooter(client: ProfileClient, resolve: M): ReadonlyArray<TextPart> {
  if (client === "phone") {
    const text = resolve(
      msg(
        "This list is for notifications only. To manage the devices that an environment trusts, open Environments, then the environment, then Connect devices.",
      ),
    );
    return [{ text, link: null }];
  }
  return linkedSentence(
    resolve(
      msg`This list is for notifications only. Trusted devices are in ${{ page: LINK_SLOT }}.`,
    ),
    "access",
    resolve,
  );
}

const JOIN_COMMAND = "cocode connect";
const JOIN_FOR_ACTIVITY_COMMAND = "cocode connect link --publish-only";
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
  const label = resolve(LINK_LABELS[link]);
  switch (link) {
    case "environments":
      return {
        label,
        detail:
          client === "phone"
            ? resolve(msg("What this device connects to, and the devices each one trusts"))
            : resolve(msg("What this device connects to")),
      };
    case "access":
      return {
        label,
        detail:
          client === "phone"
            ? resolve(msg("Pairing links and the clients each environment lets in"))
            : resolve(msg("Pairing links, clients and trusted devices")),
      };
    case "shared-context":
      return { label, detail: null };
    case "usage":
      return {
        label,
        detail: resolve(msg("Counted by each environment, not by your account")),
      };
  }
}

export function sharedContextText(hint: SharedContextHint, resolve: M): string | null {
  switch (hint) {
    case "on":
      return resolve(msg({ context: "setting state" })`On`);
    case "off":
      return resolve(msg({ context: "setting state" })`Off`);
    case "quiet":
      return null;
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

const isolated = (name: string) => `${textDirectionIsolate(name)}${name}${POP_DIRECTIONAL_ISOLATE}`;

export function removePhoneText(row: PhoneRow, resolve: M): ConfirmText {
  const name = isolated(row.name);
  return {
    title: resolve(msg`Remove “${{ name }}”?`),
    body: [
      resolve(
        msg(
          "It leaves this list and gets no more notifications or Live Activities from your account.",
        ),
      ),
      resolve(
        msg(
          "A phone that is still signed in can add itself again when CoCode opens on it. For a lost phone, use Sign out other devices first, and check this list again after two hours.",
        ),
      ),
    ],
    confirm: resolve(PROFILE_LABELS.phones.remove),
  };
}

export function deregisterText(row: RegisteredEnvironment, resolve: M): ConfirmText {
  const name = isolated(row.name);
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
        msg`To add it again, turn on CoCode Connect on that computer or run ${{ command: row.link === "activity-only" ? JOIN_FOR_ACTIVITY_COMMAND : JOIN_COMMAND }} there.`,
      ),
      ...(row.link === "activity-only"
        ? [
            resolve(
              msg(
                "If CoCode there is older than version 0.1.34, it can add itself again when it restarts. To stop that, update CoCode on that computer.",
              ),
            ),
          ]
        : []),
    ],
    confirm: resolve(PROFILE_LABELS.environments.deregister),
  };
}

const CLIENT_SIGN_OUT_TEXT = {
  phone: msg("Unsent drafts come back when you sign in again."),
  browser: null,
  "hosted-browser": msg(
    "Command line tools that you approved from this browser can be signed out too.",
  ),
  desktop: msg("CoCode cannot download updates while you are signed out."),
} as const satisfies Record<ProfileClient, string | null>;

export function signOutText(reach: SignOutReach, client: ProfileClient, resolve: M): ConfirmText {
  const confirm = resolve(PROFILE_LABELS.signOut.title);
  switch (reach) {
    case "this-device": {
      const clientText = CLIENT_SIGN_OUT_TEXT[client];
      return {
        title: resolve(msg("Sign out on this device?")),
        body: [
          resolve(
            msg(
              "Environments that this device reaches only through CoCode Connect leave it. They keep running and stay on your account. Environments with another connection stay here.",
            ),
          ),
          ...(clientText === null ? [] : [resolve(clientText)]),
        ],
        confirm,
      };
    }
    case "other-devices":
      return {
        title: resolve(msg("Sign out other devices?")),
        body: [
          resolve(
            msg(
              "Each one loses CoCode Connect when its current session ends. Devices that you paired directly keep access. Remove those in Sharing & access. This does not stop notifications on your registered phones.",
            ),
          ),
          ...(client === "hosted-browser"
            ? [
                resolve(
                  msg(
                    "Command line tools that you approved from this browser stay signed in. To end them, use Sign out on this device.",
                  ),
                ),
              ]
            : []),
        ],
        confirm,
      };
  }
}

export function otherDevicesDoneText(client: ProfileClient, resolve: M): string {
  return resolve(
    client === "hosted-browser"
      ? msg(
          "Other sign-ins ended, except command line tools that you approved from this browser. Each device stops when its current session ends.",
        )
      : msg("Other sign-ins ended. Each device stops when its current session ends."),
  );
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
