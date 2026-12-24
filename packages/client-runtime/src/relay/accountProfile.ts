import { type EnvironmentId, TrimmedNonEmptyString } from "@cocode/contracts/baseSchemas";
import type {
  EnvironmentMachineKind,
  ExecutionEnvironmentPlatformOs,
} from "@cocode/contracts/environment";
import type {
  RelayClientDeviceRecord,
  RelayClientEnvironmentRecord,
  RelayHostRequest,
} from "@cocode/contracts/relay";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { MarkedText } from "../errors/translatable.ts";
import type { CloudAccountState } from "./cloudAccountService.ts";
import {
  EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE,
  type RelayDiscoveredEnvironment,
  type RelayEnvironmentDiscoveryState,
} from "./discovery.ts";
import * as ManagedRelay from "./managedRelay.ts";
import { describeManagedRelayFailure, managedRelaySessionAtom } from "./managedRelayState.ts";
import type { SharedContextAccountOverview } from "./sharedContextState.ts";

const decodeSessionUser = Schema.decodeUnknownOption(
  Schema.Struct({
    id: TrimmedNonEmptyString,
    email: Schema.optionalKey(Schema.Unknown),
    user_metadata: Schema.optionalKey(Schema.Unknown),
    identities: Schema.optionalKey(Schema.Unknown),
  }),
);
const decodeUserMetadata = Schema.decodeUnknownOption(
  Schema.Struct({
    full_name: Schema.optionalKey(Schema.Unknown),
    name: Schema.optionalKey(Schema.Unknown),
  }),
);
const decodeText = Schema.decodeUnknownOption(TrimmedNonEmptyString);
const isGoogleIdentity = Schema.is(Schema.Struct({ provider: Schema.Literal("google") }));
const isRequestFailed = Schema.is(ManagedRelay.ManagedRelayRequestFailedError);

export interface AccountIdentity {
  readonly userId: string;
  readonly name: string | null;
  readonly email: string | null;
  readonly initials: string | null;
  readonly signsInWithGoogle: boolean;
}

const WORD_INITIAL = /[\p{L}\p{N}]\p{M}*/u;

function initialsOf(text: string): string | null {
  const initials = text.split(/\s+/u).flatMap((word) => WORD_INITIAL.exec(word)?.[0] ?? []);
  const shown = initials.length > 1 ? [initials[0], initials.at(-1)] : initials;
  return shown.join("").toUpperCase() || null;
}

/** Null only when there is no user id. Each other field decodes alone, so one odd value drops one line. */
export function accountIdentity(user: unknown): AccountIdentity | null {
  const session = Option.getOrNull(decodeSessionUser(user));
  if (session === null) return null;
  const email = Option.getOrNull(decodeText(session.email));
  const metadata = Option.getOrNull(decodeUserMetadata(session.user_metadata));
  const name =
    [metadata?.full_name, metadata?.name]
      .flatMap((value) => Option.toArray(decodeText(value)))
      .find((value) => value.toLowerCase() !== email?.toLowerCase()) ?? null;
  return {
    userId: session.id,
    name,
    email,
    initials: initialsOf(name ?? email ?? ""),
    signsInWithGoogle:
      Array.isArray(session.identities) && session.identities.some(isGoogleIdentity),
  };
}

export type CloudAvailability = "available" | "not-configured" | "origin-not-supported";

export interface ProfileAuth {
  readonly isLoaded: boolean;
  readonly authConfirmed: boolean;
  readonly user: unknown;
}

type SignIn =
  | { readonly kind: "checking" }
  | { readonly kind: "unconfirmed" }
  | { readonly kind: "signed-out" }
  | { readonly kind: "signed-in"; readonly identity: AccountIdentity };

export type SignInPhase = SignIn["kind"];

function readSignIn(auth: ProfileAuth): SignIn {
  if (!auth.isLoaded) return { kind: "checking" };
  const identity = accountIdentity(auth.user);
  if (identity !== null) return { kind: "signed-in", identity };
  return { kind: auth.authConfirmed ? "signed-out" : "unconfirmed" };
}

export function signInPhase(auth: ProfileAuth): SignInPhase {
  return readSignIn(auth).kind;
}

export type SharedContextHint = "on" | "off" | "quiet";

const SHARED_CONTEXT_HINTS = {
  "signed-out": "quiet",
  loading: "quiet",
  failed: "quiet",
  disabled: "off",
  ready: "on",
} as const satisfies Record<SharedContextAccountOverview["kind"], SharedContextHint>;

export type ProfileView =
  | { readonly kind: "unavailable"; readonly reason: Exclude<CloudAvailability, "available"> }
  | Exclude<SignIn, { readonly kind: "signed-in" }>
  | {
      readonly kind: "signed-in";
      readonly identity: AccountIdentity;
      readonly connect: ConnectView;
      readonly sharedContext: SharedContextHint;
    };

export type ConnectView =
  | { readonly kind: "preparing" }
  | { readonly kind: "not-prepared" }
  | { readonly kind: "refused"; readonly traceId: string | null }
  | {
      readonly kind: "open";
      readonly deviceOffline: boolean;
      readonly requests: Listing<RelayHostRequest>;
      readonly environments: Listing<RegisteredEnvironment>;
      readonly phones: Listing<PhoneRow>;
      readonly thisPhone: ThisPhone;
    };

export interface LoadFailure {
  readonly text: MarkedText;
  readonly traceId: string | null;
}

/** A failed refresh keeps its rows and their time. An offline page says so once, not in each list. */
export type Listing<Row> =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly failure: LoadFailure; readonly retrying: boolean }
  | {
      readonly kind: "loaded";
      readonly rows: ReadonlyArray<Row>;
      readonly loadedAt: number;
      readonly refresh:
        | { readonly kind: "idle" }
        | { readonly kind: "running" }
        | { readonly kind: "failed"; readonly failure: LoadFailure; readonly retrying: boolean };
    };

interface ConnectedHere {
  readonly kind: "connected-here";
}

/** No variant says online or offline without the time of the check. */
export type TunnelPresence =
  | ConnectedHere
  | { readonly kind: "unknown" }
  | { readonly kind: "checking" }
  | { readonly kind: "online"; readonly checkedAt: string }
  | {
      readonly kind: "offline";
      readonly checkedAt: string;
      readonly reason: "tunnel-removed" | "no-answer";
    }
  | { readonly kind: "check-failed"; readonly failure: LoadFailure };

export type RegisteredEnvironment = {
  readonly environmentId: EnvironmentId;
  /** The first link date. The relay keeps it when the same account links this environment again. */
  readonly linkedAt: string;
  readonly name: string;
  readonly machine: EnvironmentMachineKind;
  readonly os: Exclude<ExecutionEnvironmentPlatformOs, "unknown"> | null;
  readonly serverVersion: string | null;
} & (
  | { readonly link: "tunnel"; readonly presence: TunnelPresence }
  | {
      readonly link: "activity-only";
      readonly presence: ConnectedHere | { readonly kind: "not-checkable" };
    }
);

const ALERT_FIELDS = [
  ["approval", "notifyOnApproval"],
  ["input", "notifyOnInput"],
  ["completion", "notifyOnCompletion"],
  ["failure", "notifyOnFailure"],
] as const satisfies ReadonlyArray<
  readonly [string, keyof RelayClientDeviceRecord["notifications"]]
>;
export type AlertType = (typeof ALERT_FIELDS)[number][0];

export interface PhoneRow {
  readonly deviceId: string;
  readonly name: string;
  readonly platform: RelayClientDeviceRecord["platform"];
  readonly iosMajorVersion: number | null;
  readonly appVersion: string | null;
  readonly alerts:
    | { readonly kind: "off" }
    | { readonly kind: "none-selected" }
    | { readonly kind: "on"; readonly types: ReadonlyArray<AlertType> };
  readonly liveActivities: boolean;
  /** The last registration write. It is not the last use. */
  readonly updatedAt: string;
  readonly isThisPhone: boolean;
}

/** `quiet`: a client that is no phone, or a status that is not known yet. */
export type ThisPhone = "quiet" | "listed" | "registering" | "not-listed";

export interface ProfileSources {
  readonly availability: CloudAvailability;
  readonly auth: ProfileAuth;
  readonly account: CloudAccountState;
  readonly relayAccountId: string | null;
  readonly requests: AsyncResult.AsyncResult<ReadonlyArray<RelayHostRequest>, unknown>;
  readonly environments: AsyncResult.AsyncResult<
    ReadonlyArray<RelayClientEnvironmentRecord>,
    unknown
  >;
  readonly phones: AsyncResult.AsyncResult<ReadonlyArray<RelayClientDeviceRecord>, unknown>;
  readonly discovery: RelayEnvironmentDiscoveryState;
  readonly connectedHere: ReadonlySet<EnvironmentId>;
  readonly deviceOffline: boolean;
  readonly sharedContext: SharedContextAccountOverview["kind"];
  readonly thisPhone: {
    readonly deviceId: string | null;
    readonly status: "unknown" | "pending" | "registered" | "failed";
  } | null;
}

export type ProfileLink = "environments" | "access" | "shared-context" | "usage";

function loadFailure(cause: Cause.Cause<unknown>): LoadFailure {
  const { message, i18nMessage, traceId } = describeManagedRelayFailure(cause);
  return { text: i18nMessage ?? [message], traceId };
}

function isRefusal(cause: Cause.Cause<unknown>): boolean {
  const error = Cause.squash(cause);
  return isRequestFailed(error) && error.relayError?._tag === "RelayAuthInvalidError";
}

function listing<Source, Row>(
  result: AsyncResult.AsyncResult<ReadonlyArray<Source>, unknown>,
  deviceOffline: boolean,
  toRows: (records: ReadonlyArray<Source>) => ReadonlyArray<Row>,
): Listing<Row> {
  switch (result._tag) {
    case "Initial":
      return { kind: "loading" };
    case "Success":
      return {
        kind: "loaded",
        rows: toRows(result.value),
        loadedAt: result.timestamp,
        refresh: { kind: result.waiting ? "running" : "idle" },
      };
    case "Failure": {
      const failure = loadFailure(result.cause);
      if (Option.isNone(result.previousSuccess)) {
        return { kind: "failed", failure, retrying: result.waiting };
      }
      const { value, timestamp } = result.previousSuccess.value;
      return {
        kind: "loaded",
        rows: toRows(value),
        loadedAt: timestamp,
        refresh: deviceOffline
          ? { kind: "idle" }
          : { kind: "failed", failure, retrying: result.waiting },
      };
    }
  }
}

function keepLastChecks(
  last: RelayEnvironmentDiscoveryState,
  current: RelayEnvironmentDiscoveryState,
): RelayEnvironmentDiscoveryState {
  const environments = new Map(current.environments);
  for (const [environmentId, known] of last.environments) {
    const next = environments.get(environmentId);
    if (next === undefined ? !current.listed : next.availability === "checking") {
      environments.set(environmentId, known);
    } else if (next !== undefined && Option.isNone(next.status)) {
      environments.set(environmentId, { ...next, status: known.status });
    }
  }
  return { ...current, environments };
}

interface AccountChecks {
  readonly accountId: string | null;
  readonly discovery: RelayEnvironmentDiscoveryState;
}

/**
 * Discovery for the account of the relay session. A refresh empties discovery first, so the last
 * check of an environment stays until a new one answers. The session changes before discovery
 * empties, so the state that discovery holds at that moment never counts for the next account.
 */
export function createLastChecksAtom(
  discoveryAtom: Atom.Atom<RelayEnvironmentDiscoveryState>,
): Atom.Atom<RelayEnvironmentDiscoveryState> {
  return Atom.make((get): AccountChecks => {
    const accountId = get(managedRelaySessionAtom)?.accountId ?? null;
    const current = get(discoveryAtom);
    const last = Option.getOrNull(get.self<AccountChecks>());
    if (last === null) return { accountId, discovery: current };
    return {
      accountId,
      discovery:
        last.accountId === accountId
          ? keepLastChecks(last.discovery, current)
          : EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE,
    };
  }).pipe(
    Atom.map(({ discovery }) => discovery),
    Atom.withLabel("managed-relay:last-checks"),
  );
}

function tunnelPresence(
  discovered: RelayDiscoveredEnvironment | undefined,
  refreshing: boolean,
): TunnelPresence {
  if (discovered === undefined || discovered.availability === "checking") {
    return { kind: refreshing ? "checking" : "unknown" };
  }
  if (discovered.availability === "error") {
    return Option.match(discovered.error, {
      onNone: () => ({ kind: "unknown" }),
      onSome: (error) => ({ kind: "check-failed", failure: loadFailure(Cause.fail(error)) }),
    });
  }
  const status = Option.getOrNull(discovered.status);
  if (status === null || Number.isNaN(Date.parse(status.checkedAt))) return { kind: "unknown" };
  const { checkedAt } = status;
  return status.status === "online"
    ? { kind: "online", checkedAt }
    : {
        kind: "offline",
        checkedAt,
        reason: status.offlineReason === "tunnel_released" ? "tunnel-removed" : "no-answer",
      };
}

function registeredEnvironment(
  record: RelayClientEnvironmentRecord,
  { connectedHere, discovery }: ProfileSources,
): RegisteredEnvironment {
  const { environmentId, linkedAt } = record;
  const discovered = discovery.environments.get(environmentId);
  const checked =
    discovered === undefined ? undefined : Option.getOrUndefined(discovered.status)?.descriptor;
  const os = checked?.platform.os ?? "unknown";
  const environment = {
    environmentId,
    linkedAt,
    name: checked?.label ?? record.label,
    machine: checked?.platform.machine ?? "server",
    os: os === "unknown" ? null : os,
    serverVersion: checked?.serverVersion ?? null,
  };
  const connected: ConnectedHere | null = connectedHere.has(environmentId)
    ? { kind: "connected-here" }
    : null;
  return record.endpoint.providerKind === "cloudflare_tunnel"
    ? {
        ...environment,
        link: "tunnel",
        presence: connected ?? tunnelPresence(discovered, discovery.refreshing),
      }
    : { ...environment, link: "activity-only", presence: connected ?? { kind: "not-checkable" } };
}

function phoneRow(record: RelayClientDeviceRecord, thisDeviceId: string | null): PhoneRow {
  const { notifications } = record;
  const types = ALERT_FIELDS.flatMap(([type, field]) => (notifications[field] ? [type] : []));
  return {
    deviceId: record.deviceId,
    name: record.label,
    platform: record.platform,
    iosMajorVersion: record.iosMajorVersion,
    appVersion: record.appVersion,
    alerts: !notifications.enabled
      ? { kind: "off" }
      : types.length === 0
        ? { kind: "none-selected" }
        : { kind: "on", types },
    liveActivities: record.liveActivities.enabled,
    updatedAt: record.updatedAt,
    isThisPhone: record.deviceId === thisDeviceId,
  };
}

function thisPhoneState(phone: ProfileSources["thisPhone"], phones: Listing<PhoneRow>): ThisPhone {
  if (phone === null) return "quiet";
  if (phones.kind === "loaded" && phones.rows.some((row) => row.isThisPhone)) return "listed";
  if (phone.status === "pending") return "registering";
  if (phone.deviceId === null || phone.status === "unknown" || phones.kind !== "loaded") {
    return "quiet";
  }
  const { refresh } = phones;
  const isReading = refresh.kind === "running" || (refresh.kind === "failed" && refresh.retrying);
  return phone.status === "registered" && isReading ? "registering" : "not-listed";
}

function describeConnect(sources: ProfileSources, userId: string): ConnectView {
  const { account, relayAccountId, deviceOffline } = sources;
  if (account._tag === "Failed" && account.accountId === userId) return { kind: "not-prepared" };
  if (account._tag !== "Active" || account.accountId !== userId || relayAccountId !== userId) {
    return { kind: "preparing" };
  }

  const environments = listing(sources.environments, deviceOffline, (records) =>
    records
      .map((record) => registeredEnvironment(record, sources))
      .sort(
        (left, right) =>
          left.name.localeCompare(right.name) ||
          left.environmentId.localeCompare(right.environmentId),
      ),
  );
  const hasRows = environments.kind === "loaded" && environments.rows.length > 0;
  if (
    sources.environments._tag === "Failure" &&
    !hasRows &&
    isRefusal(sources.environments.cause)
  ) {
    return { kind: "refused", traceId: loadFailure(sources.environments.cause).traceId };
  }

  const thisDeviceId = sources.thisPhone?.deviceId ?? null;
  const phones = listing(sources.phones, deviceOffline, (records) =>
    records
      .map((record) => phoneRow(record, thisDeviceId))
      .sort(
        (left, right) =>
          Number(right.isThisPhone) - Number(left.isThisPhone) ||
          left.name.localeCompare(right.name) ||
          left.deviceId.localeCompare(right.deviceId),
      ),
  );
  return {
    kind: "open",
    deviceOffline,
    requests: listing(sources.requests, deviceOffline, (requests) => requests),
    environments,
    phones,
    thisPhone: thisPhoneState(sources.thisPhone, phones),
  };
}

/**
 * Order: availability, sign-in, activation, relay session of the same account, refusal of the
 * environments list, then the lists. The first problem wins and hides the ones after it.
 */
export function describeProfile(sources: ProfileSources): ProfileView {
  if (sources.availability !== "available") {
    return { kind: "unavailable", reason: sources.availability };
  }
  const signIn = readSignIn(sources.auth);
  if (signIn.kind !== "signed-in") return signIn;
  return {
    ...signIn,
    connect: describeConnect(sources, signIn.identity.userId),
    sharedContext: SHARED_CONTEXT_HINTS[sources.sharedContext],
  };
}
