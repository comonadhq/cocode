import { ManagedPolicyDocument, type ManagedPolicySummary } from "@cocode/contracts/managedPolicy";
import { type ReleaseChannel } from "@cocode/shared/releaseResource";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as HostProcess from "@cocode/shared/HostProcess";
import {
  ManagedPolicyFileError,
  managedPolicyPath,
  readManagedPolicy,
  readManagedPolicyFile,
  resolveRemotePolicy,
} from "@cocode/shared/managedPolicyFile";

import { telemetryChannel } from "../config.ts";
import * as ManagedLimits from "./managedLimits.ts";
import * as ManagedProviders from "./managedProviders.ts";
import * as ManagedSettings from "./managedSettings.ts";

export class ManagedPolicy extends Context.Service<
  ManagedPolicy,
  {
    readonly path: string;
    readonly document: ManagedPolicyDocument | undefined;
    readonly settings: ManagedSettings.ManagedSettings;
    readonly providers: ManagedProviders.ManagedProviders;
    readonly summary: ManagedPolicySummary | undefined;
  }
>()("cocode/policy/ManagedPolicy") {}

type LimitsSummary = NonNullable<ManagedPolicySummary["limits"]>;

const encodeDocumentJson = Schema.encodeEffect(Schema.fromJsonString(ManagedPolicyDocument));

/** What `cocode policy show` compares to tell whether the running server loaded this policy. */
export const loadedPolicy = Effect.fn("ManagedPolicy.loadedPolicy")(function* (
  policy: Pick<ManagedPolicy["Service"], "path" | "document">,
) {
  if (policy.document === undefined) return null;
  const json = yield* encodeDocumentJson(policy.document).pipe(Effect.orDie);
  const digest = yield* (yield* Digest.Digest).digest(
    Digest.sha256,
    new TextEncoder().encode(json),
  );
  return {
    source: policy.path,
    organization: policy.document.organization,
    fingerprint: Hex.encode(digest).slice(0, 12),
  };
});

/** The organization whose policy switches `capability` off. Only an explicit `false` restricts. */
export function deniedBy(
  policy: Pick<ManagedPolicy["Service"], "document">,
  capability:
    | "webhookTasks"
    | "browserCookieImport"
    | "browserExtensions"
    | "browserExtensionNativeMessaging"
    | "previewTunnel"
    | "worktreeLayoutCommands"
    | "linkedEnvironments",
): string | undefined {
  return policy.document?.limits?.[capability] === false ? policy.document.organization : undefined;
}

/**
 * Settings since removed. A policy that locked one off still applies: links and the MCP gateway
 * become limits, and Simlock pools a locked empty list.
 */
const withRetiredSettings = (document: ManagedPolicyDocument): ManagedPolicyDocument => {
  const {
    linkedEnvironmentsEnabled: links,
    mcpGatewayEnabled: gateway,
    simlockDeviceHostsEnabled: simlock,
    ...settings
  } = document.settings ?? {};
  if (links === undefined && gateway === undefined && simlock === undefined) return document;
  const lockedOff = (entry: typeof links) => entry?.locked === true && entry.value === false;
  const limits = {
    ...(lockedOff(links) ? { linkedEnvironments: false } : {}),
    ...(lockedOff(gateway) ? { mcpGateway: false } : {}),
    ...document.limits,
  };
  return {
    ...document,
    settings: {
      ...settings,
      ...(lockedOff(simlock) ? { simlockDeviceHosts: { value: [], locked: true } } : {}),
    },
    ...(Object.keys(limits).length === 0 ? {} : { limits }),
  };
};

/** Build the service from a decoded document. It fails when this build cannot enforce it. */
export const fromDocument = Effect.fn("ManagedPolicy.fromDocument")(function* (
  path: string,
  input: ManagedPolicyDocument | undefined,
) {
  const document = input === undefined ? undefined : withRetiredSettings(input);
  if (document === undefined) {
    return ManagedPolicy.of({
      path,
      document: undefined,
      settings: ManagedSettings.unmanagedSettings,
      providers: ManagedProviders.unmanagedProviders,
      summary: undefined,
    });
  }
  const maxRuntimeMode = document.limits?.maxRuntimeMode;
  const settings = ManagedSettings.makeManagedSettings(document.settings ?? {}, maxRuntimeMode);
  if (settings._tag === "Invalid") {
    return yield* new ManagedPolicyFileError({ path, reason: settings.reason });
  }
  const providerLimits = document.limits?.providers;
  const providers =
    providerLimits === undefined && maxRuntimeMode === undefined
      ? undefined
      : ManagedProviders.makeManagedProviders(providerLimits ?? {}, maxRuntimeMode);
  if (providers?._tag === "Invalid") {
    return yield* new ManagedPolicyFileError({ path, reason: providers.reason });
  }
  const lockedInstanceFields = providers?.providers.lockedInstanceFields ?? {};
  return ManagedPolicy.of({
    path,
    document,
    settings: settings.settings,
    providers: providers?.providers ?? ManagedProviders.unmanagedProviders,
    summary: {
      organization: document.organization,
      ...(document.supportUrl === undefined ? {} : { supportUrl: document.supportUrl }),
      lockedSettings: settings.settings.lockedPaths,
      ...(document.limits === undefined
        ? {}
        : { limits: summarizeLimits(document, lockedInstanceFields) }),
    },
  });
});

function summarizeLimits(
  document: ManagedPolicyDocument,
  lockedInstanceFields: Readonly<Record<string, ReadonlyArray<string>>>,
): LimitsSummary {
  const {
    maxRuntimeMode,
    clients,
    webhookTasks,
    browserCookieImport,
    browserExtensions,
    browserExtensionNativeMessaging,
    previewTunnel,
    worktreeLayoutCommands,
    linkedEnvironments,
    mcpGateway,
    providers,
  } = document.limits ?? {};
  const updates = document.limits?.updates;
  const hasLockedFields = Object.keys(lockedInstanceFields).length > 0;
  return {
    ...(maxRuntimeMode === undefined ? {} : { maxRuntimeMode }),
    ...(clients === undefined ? {} : { clients }),
    ...(ManagedLimits.allowsConnect({ document }) ? {} : { connect: false }),
    ...(webhookTasks === undefined ? {} : { webhookTasks }),
    ...(browserCookieImport === undefined ? {} : { browserCookieImport }),
    ...(browserExtensions === undefined ? {} : { browserExtensions }),
    ...(browserExtensionNativeMessaging === undefined ? {} : { browserExtensionNativeMessaging }),
    ...(previewTunnel === undefined ? {} : { previewTunnel }),
    ...(worktreeLayoutCommands === undefined ? {} : { worktreeLayoutCommands }),
    ...(linkedEnvironments === undefined ? {} : { linkedEnvironments }),
    ...(mcpGateway === undefined ? {} : { mcpGateway }),
    ...(providers?.allowedDrivers === undefined && !hasLockedFields
      ? {}
      : {
          providers: {
            ...(providers?.allowedDrivers === undefined
              ? {}
              : { allowedDrivers: providers.allowedDrivers }),
            ...(hasLockedFields ? { lockedInstanceFields } : {}),
          },
        }),
    ...(updates === undefined ? {} : { updates: { mode: updates.mode } }),
  };
}

const checkRemote = (document: ManagedPolicyDocument) => fromDocument("remote", document);

/** Read and validate the policy at `path`. A missing file means no policy. */
export const load = Effect.fn("ManagedPolicy.load")(function* (path: string) {
  const document = yield* readManagedPolicyFile(path);
  if (document === undefined) return yield* fromDocument(path, undefined);
  const found = yield* resolveRemotePolicy({ source: path, document }, checkRemote, false);
  return yield* fromDocument(found.source, found.document);
});

/** Release builds ignore the dev path, because any override a user can set gets around the policy. */
export const make = Effect.fn("ManagedPolicy.make")(function* (channel: ReleaseChannel) {
  const devPath =
    channel === "dev"
      ? yield* Config.option(Config.String("COCODE_DEV_MANAGED_POLICY_PATH")).pipe(
          Effect.orElseSucceed(() => Option.none<string>()),
        )
      : Option.none<string>();
  const platform = yield* HostProcess.Platform;
  const policy = yield* Option.match(devPath, {
    onSome: load,
    onNone: () =>
      readManagedPolicy(platform, checkRemote).pipe(
        Effect.flatMap((found) =>
          fromDocument(found?.source ?? managedPolicyPath(platform), found?.document),
        ),
      ),
  });
  if (policy.summary !== undefined) {
    yield* Effect.logInfo("Managed policy applies.", {
      path: policy.path,
      organization: policy.summary.organization,
      lockedSettings: policy.summary.lockedSettings,
    });
  }
  return policy;
});

export const layer = Layer.effect(ManagedPolicy, make(telemetryChannel)).pipe(
  Layer.provide(FetchHttpClient.layer),
);

/** A policy for tests. `undefined` means no policy. */
export const layerTest = (document?: ManagedPolicyDocument) =>
  Layer.effect(ManagedPolicy, fromDocument("/test/policy.json", document));
