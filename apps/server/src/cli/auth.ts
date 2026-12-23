import {
  AuthAccessWriteScope,
  AuthCreateMcpPatInput,
  AuthCreateMcpPatResult,
  AuthMcpClient,
  AuthMcpClientAccess,
  AuthMcpPatTtlDays,
  AuthRevokePairingLinkInput,
  AuthStandardClientScopes,
} from "@cocode/contracts/auth";
import { AuthSessionId } from "@cocode/contracts/baseSchemas";
import { ExecutionEnvironmentDescriptor } from "@cocode/contracts/environment";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as McpClients from "../auth/McpClients.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { isProcessAlive, readPersistedServerRuntimeState } from "../serverRuntimeState.ts";

import {
  formatConnectDeviceList,
  formatIssuedPairingCredential,
  formatIssuedSession,
  formatPairingCredentialList,
  formatSessionList,
} from "../cliAuthFormat.ts";
import * as ServerConfig from "../config.ts";
import { authScopesFlag } from "./authScopes.ts";
import {
  authLocationFlags,
  type CliAuthLocationFlags,
  DurationFromString,
  resolveCliAuthConfig,
} from "./config.ts";
import * as RunningServer from "./runningServer.ts";

const runWithEnvironmentAuth = Effect.fn("auth.runWithEnvironmentAuth")(function* <A, E, R>(
  flags: CliAuthLocationFlags,
  run: (environmentAuth: EnvironmentAuth.EnvironmentAuth["Service"]) => Effect.Effect<A, E, R>,
  options?: {
    readonly quietLogs?: boolean;
  },
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel, options);
  const minimumLogLevel = options?.quietLogs ? "Error" : config.logLevel;
  return yield* Effect.gen(function* () {
    const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
    return yield* run(environmentAuth);
  }).pipe(
    Effect.provide(
      EnvironmentAuth.layerRuntime.pipe(Layer.provideMerge(ServerConfig.layer(config))),
    ),
    Effect.provideService(References.MinimumLogLevel, minimumLogLevel),
  );
});

/** Access changes go through a running server, which applies them to its open connections. */
const changeAccess = <A, E, R, E2, R2>(change: {
  readonly viaServer: (client: RunningServer.ServerClient) => Effect.Effect<A, E, R>;
  readonly locally: Effect.Effect<A, E2, R2>;
}) => RunningServer.changeState({ scopes: [AuthAccessWriteScope], ...change });

const ttlFlag = Flag.String("ttl").pipe(
  Flag.withSchema(DurationFromString),
  Flag.withDescription("TTL, for example `5m`, `1h`, `30d`, or `15 minutes`."),
  Flag.optional,
);

const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Emit JSON instead of human-readable output."),
  Flag.withDefault(false),
);

const labelFlag = Flag.String("label").pipe(
  Flag.withDescription("Optional human-readable label."),
  Flag.optional,
);

const subjectFlag = Flag.String("subject").pipe(
  Flag.withDescription("Optional session subject."),
  Flag.optional,
);

const baseUrlFlag = Flag.String("base-url").pipe(
  Flag.withSchema(
    Schema.URLFromString.pipe(
      Schema.check(
        Schema.makeFilter((url) => url.protocol === "http:" || url.protocol === "https:", {
          expected: "an http:// or https:// URL",
        }),
      ),
    ),
  ),
  Flag.withDescription("Optional public base URL used to print a ready `/pair#token=...` link."),
  Flag.optional,
);

const tokenOnlyFlag = Flag.Boolean("token-only").pipe(
  Flag.withDescription("Print only the issued bearer token."),
  Flag.withDefault(false),
);

const pairingCreateCommand = Command.make("create", {
  ...authLocationFlags,
  scopes: authScopesFlag(AuthStandardClientScopes),
  ttl: ttlFlag,
  label: labelFlag,
  baseUrl: baseUrlFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Issue a new client pairing token."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(
      flags,
      (environmentAuth) =>
        Effect.gen(function* () {
          const issued = yield* environmentAuth.createPairingLink({
            scopes: flags.scopes,
            subject: "one-time-token",
            ...(Option.isSome(flags.ttl) ? { ttl: flags.ttl.value } : {}),
            ...(Option.isSome(flags.label) ? { label: flags.label.value } : {}),
          });
          const output = formatIssuedPairingCredential(issued, {
            json: flags.json,
            ...(Option.isSome(flags.baseUrl) ? { baseUrl: flags.baseUrl.value.href } : {}),
          });
          yield* Console.log(output);
        }),
      {
        quietLogs: flags.json,
      },
    ),
  ),
);

const pairingListCommand = Command.make("list", {
  ...authLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List active client pairing tokens without revealing their secrets."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(
      flags,
      (environmentAuth) =>
        Effect.gen(function* () {
          const pairingLinks = yield* environmentAuth.listPairingLinks({
            excludeSubjects: [EnvironmentAuth.INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT],
          });
          yield* Console.log(formatPairingCredentialList(pairingLinks, { json: flags.json }));
        }),
      {
        quietLogs: flags.json,
      },
    ),
  ),
);

const pairingRevokeCommand = Command.make("revoke", {
  ...authLocationFlags,
  id: Argument.String("id").pipe(
    Argument.withDescription("Pairing credential id to revoke."),
    // Same schema the server applies, so both paths revoke the same id.
    Argument.withSchema(AuthRevokePairingLinkInput.fields.id),
  ),
}).pipe(
  Command.withDescription("Revoke an active client pairing token."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(flags, (environmentAuth) =>
      Effect.gen(function* () {
        const revoked = yield* changeAccess({
          viaServer: (client) =>
            client.auth
              .revokePairingLink({ headers: {}, payload: { id: flags.id } })
              .pipe(Effect.map((result) => result.revoked)),
          locally: environmentAuth.revokePairingLink(flags.id),
        });
        yield* Console.log(
          revoked
            ? `Revoked pairing credential ${flags.id}.\n`
            : `No active pairing credential found for ${flags.id}.\n`,
        );
      }),
    ),
  ),
);

const pairingCommand = Command.make("pairing").pipe(
  Command.withDescription("Manage one-time client pairing tokens."),
  Command.withSubcommands([pairingCreateCommand, pairingListCommand, pairingRevokeCommand]),
);

class ConnectDeviceCodeError extends Schema.TaggedError<ConnectDeviceCodeError>()(
  "ConnectDeviceCodeError",
  {
    code: Schema.String,
    devices: Schema.Literals(["waiting", "trusted"]),
    matches: Schema.Literals(["none", "several"]),
  },
) {
  override get message(): string {
    return this.matches === "none"
      ? `No ${this.devices} CoCode Connect device shows ${this.code}.`
      : `More than one ${this.devices} CoCode Connect device shows ${this.code}, so nothing changed. Use a client to pick the device.`;
  }
}

const connectDeviceListCommand = Command.make("list", {
  ...authLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "List CoCode Connect devices waiting for approval and those already trusted.",
  ),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(
      flags,
      (environmentAuth) =>
        Effect.gen(function* () {
          const waiting = (yield* environmentAuth.listPairingLinks()).flatMap((link) =>
            link.connectDeviceRequest ? [link.connectDeviceRequest] : [],
          );
          const trusted = yield* environmentAuth.listConnectDevices();
          yield* Console.log(formatConnectDeviceList({ waiting, trusted }, { json: flags.json }));
        }),
      { quietLogs: flags.json },
    ),
  ),
);

const verificationCodeArgument = Argument.String("code").pipe(
  Argument.withDescription("The code the device shows, such as `K7QM-2XFD`."),
);

const onlyMatch = <A>(
  matches: ReadonlyArray<A>,
  failure: Omit<ConstructorParameters<typeof ConnectDeviceCodeError>[0], "matches">,
) => {
  const [match, ...others] = matches;
  return match === undefined
    ? Effect.fail(new ConnectDeviceCodeError({ ...failure, matches: "none" }))
    : others.length > 0
      ? Effect.fail(new ConnectDeviceCodeError({ ...failure, matches: "several" }))
      : Effect.succeed(match);
};

const connectDeviceApproveCommand = Command.make("approve", {
  ...authLocationFlags,
  code: verificationCodeArgument,
}).pipe(
  Command.withDescription("Approve the waiting CoCode Connect device that shows this code."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(flags, (environmentAuth) =>
      Effect.gen(function* () {
        const policy = yield* ManagedPolicy.ManagedPolicy;
        if (!ManagedLimits.allowsConnect(policy)) {
          return yield* ManagedLimits.refuseConnect(policy);
        }
        const failure = { code: flags.code, devices: "waiting" } as const;
        const pairingLinkId = yield* onlyMatch(
          yield* environmentAuth.connectRequestsShowingCode(flags.code),
          failure,
        );
        const approved = yield* changeAccess({
          viaServer: (client) =>
            client.auth
              .approveConnectDevice({ headers: {}, payload: { pairingLinkId } })
              .pipe(Effect.map((result) => result.approved)),
          locally: environmentAuth.approveConnectDevice(pairingLinkId),
        });
        if (!approved) return yield* new ConnectDeviceCodeError({ ...failure, matches: "none" });
        yield* Console.log(`Approved ${flags.code}. The device connects on its next try.\n`);
      }),
    ),
  ),
);

const connectDeviceRevokeCommand = Command.make("revoke", {
  ...authLocationFlags,
  code: verificationCodeArgument,
}).pipe(
  Command.withDescription("Stop trusting a CoCode Connect device and end its sessions."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(flags, (environmentAuth) =>
      Effect.gen(function* () {
        const { proofKeyThumbprint } = yield* onlyMatch(
          yield* environmentAuth.connectDevicesShowingCode(flags.code),
          { code: flags.code, devices: "trusted" },
        );
        yield* changeAccess({
          viaServer: (client) =>
            client.auth
              .revokeConnectDevice({ headers: {}, payload: { proofKeyThumbprint } })
              .pipe(Effect.map((result) => result.revoked)),
          locally: environmentAuth.revokeConnectDevice(proofKeyThumbprint),
        });
        yield* Console.log(
          `Revoked ${flags.code}. If approval for new devices is off, it can connect again on its own.\n`,
        );
      }),
    ),
  ),
);

const connectDeviceCommand = Command.make("connect-device").pipe(
  Command.withDescription(
    "Approve and revoke devices that reach this host through CoCode Connect.",
  ),
  Command.withSubcommands([
    connectDeviceListCommand,
    connectDeviceApproveCommand,
    connectDeviceRevokeCommand,
  ]),
);

const sessionIssueCommand = Command.make("issue", {
  ...authLocationFlags,
  scopes: authScopesFlag(AuthStandardClientScopes),
  ttl: ttlFlag,
  label: labelFlag,
  subject: subjectFlag,
  tokenOnly: tokenOnlyFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Issue a scoped bearer access token for headless or remote clients."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(
      flags,
      (environmentAuth) =>
        Effect.gen(function* () {
          const issued = yield* environmentAuth.issueSession({
            scopes: flags.scopes,
            ...(Option.isSome(flags.ttl) ? { ttl: flags.ttl.value } : {}),
            ...(Option.isSome(flags.label) ? { label: flags.label.value } : {}),
            ...(Option.isSome(flags.subject) ? { subject: flags.subject.value } : {}),
          });
          yield* Console.log(
            formatIssuedSession(issued, {
              json: flags.json,
              tokenOnly: flags.tokenOnly,
            }),
          );
        }),
      {
        quietLogs: flags.json || flags.tokenOnly,
      },
    ),
  ),
);

const sessionListCommand = Command.make("list", {
  ...authLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List active sessions without revealing bearer tokens."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(
      flags,
      (environmentAuth) =>
        Effect.gen(function* () {
          const sessions = yield* environmentAuth.listSessions();
          yield* Console.log(formatSessionList(sessions, { json: flags.json }));
        }),
      {
        quietLogs: flags.json,
      },
    ),
  ),
);

const sessionRevokeCommand = Command.make("revoke", {
  ...authLocationFlags,
  sessionId: Argument.String("session-id").pipe(
    Argument.withDescription("Session id to revoke."),
    Argument.withSchema(AuthSessionId),
  ),
}).pipe(
  Command.withDescription("Revoke an active session."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(flags, (environmentAuth) =>
      Effect.gen(function* () {
        const revoked = yield* changeAccess({
          viaServer: (client) =>
            client.auth
              .revokeClient({ headers: {}, payload: { sessionId: flags.sessionId } })
              .pipe(Effect.map((result) => result.revoked)),
          locally: environmentAuth.revokeSession(flags.sessionId),
        });
        yield* Console.log(
          revoked
            ? `Revoked session ${flags.sessionId}.\n`
            : `No active session found for ${flags.sessionId}.\n`,
        );
      }),
    ),
  ),
);

const sessionCommand = Command.make("session").pipe(
  Command.withDescription("Manage bearer sessions."),
  Command.withSubcommands([sessionIssueCommand, sessionListCommand, sessionRevokeCommand]),
);

class McpTokenServerOutdatedError extends Schema.TaggedError<McpTokenServerOutdatedError>()(
  "McpTokenServerOutdatedError",
  { origin: Schema.String, serverVersion: Schema.String },
) {
  override get message(): string {
    return `The CoCode server at ${this.origin} (${this.serverVersion}) does not accept personal access tokens. Update the server, then retry.`;
  }
}

class McpTokenServerUnreachableError extends Schema.TaggedError<McpTokenServerUnreachableError>()(
  "McpTokenServerUnreachableError",
  { origin: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not reach the CoCode server at ${this.origin} to check that it accepts personal access tokens.`;
  }
}

const SERVER_PROBE_TIMEOUT = Duration.seconds(5);

const ensureRunningServerAcceptsTokens = Effect.fn("auth.ensureRunningServerAcceptsTokens")(
  function* (serverRuntimeStatePath: string) {
    const runtimeState = yield* readPersistedServerRuntimeState(serverRuntimeStatePath);
    if (Option.isNone(runtimeState) || !isProcessAlive(runtimeState.value.pid)) return;
    const origin = runtimeState.value.origin;
    const client = yield* HttpClient.HttpClient;
    const descriptor = yield* client
      .get(new URL("/.well-known/cocode/environment", origin).href)
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(ExecutionEnvironmentDescriptor)),
        Effect.timeout(SERVER_PROBE_TIMEOUT),
        Effect.mapError((cause) => new McpTokenServerUnreachableError({ origin, cause })),
      );
    if (descriptor.capabilities.mcpClients !== true) {
      return yield* new McpTokenServerOutdatedError({
        origin,
        serverVersion: descriptor.serverVersion,
      });
    }
  },
);

const runWithMcpClients = Effect.fn("auth.runWithMcpClients")(function* <A, E, R>(
  flags: CliAuthLocationFlags,
  run: (
    mcpClients: McpClients.McpClients["Service"],
    config: ServerConfig.ServerConfig["Service"],
  ) => Effect.Effect<A, E, R>,
  options: { readonly quietLogs: boolean },
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel, options);
  return yield* McpClients.McpClients.pipe(
    Effect.flatMap((mcpClients) => run(mcpClients, config)),
    Effect.provide(
      Layer.mergeAll(
        McpClients.layer.pipe(Layer.provide(EnvironmentAuth.layerRuntime)),
        FetchHttpClient.layer,
      ).pipe(Layer.provide(ServerConfig.layer(config))),
    ),
    Effect.provideService(
      References.MinimumLogLevel,
      options.quietLogs ? "Error" : config.logLevel,
    ),
  );
});

const TokenTtlDaysFromString = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^\d+d$/)),
  Schema.decodeTo(
    AuthMcpPatTtlDays,
    SchemaTransformation.transform({
      decode: (text) => Number.parseInt(text, 10),
      encode: (days) => `${days}d`,
    }),
  ),
);

const decodeMcpPatInput = Schema.decodeEffect(AuthCreateMcpPatInput);
const encodeCreatedToken = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(AuthCreateMcpPatResult)),
);
const encodeTokenList = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(Schema.Array(AuthMcpClient))),
);

const formatToken = (client: AuthMcpClient) =>
  [
    `${client.sessionId} (${client.label})`,
    `  access: ${client.access ?? "not recorded"}`,
    `  expires: ${DateTime.formatIso(client.expiresAt)}`,
    `  last used: ${client.lastUsedAt === null ? "never" : DateTime.formatIso(client.lastUsedAt)}`,
  ].join("\n");

const tokenCreateCommand = Command.make("create", {
  ...authLocationFlags,
  label: Flag.String("label").pipe(
    Flag.withDescription("Name of the agent or job that uses the token, such as `ci`."),
  ),
  access: Flag.Literals("access", AuthMcpClientAccess.literals).pipe(
    Flag.withDescription("What the agent may do: read-only, or the broadest runtime mode."),
    Flag.optional,
  ),
  ttl: Flag.String("ttl").pipe(
    Flag.withSchema(TokenTtlDaysFromString),
    Flag.withDescription("Lifetime in days, from `1d` to `365d`. The default is `30d`."),
    Flag.optional,
  ),
  json: jsonFlag,
  tokenOnly: tokenOnlyFlag,
}).pipe(
  Command.withDescription(
    "Create a personal access token for an outside agent. It works only on /mcp.",
  ),
  Command.withHandler((flags) =>
    runWithMcpClients(
      flags,
      (mcpClients, config) =>
        Effect.gen(function* () {
          const input = yield* decodeMcpPatInput({
            label: flags.label,
            ...(Option.isSome(flags.access) ? { access: flags.access.value } : {}),
            ...(Option.isSome(flags.ttl) ? { ttlDays: flags.ttl.value } : {}),
          });
          yield* ensureRunningServerAcceptsTokens(config.serverRuntimeStatePath);
          const created = yield* mcpClients.createPat(input);
          if (flags.tokenOnly) return yield* Console.log(Redacted.value(created.token));
          if (flags.json) return yield* Console.log(yield* encodeCreatedToken(created));
          yield* Console.log(
            [
              `Created personal access token ${created.client.sessionId}.`,
              `Token: ${Redacted.value(created.token)}`,
              `Access: ${input.access}`,
              `Expires at: ${DateTime.formatIso(created.client.expiresAt)}`,
              "CoCode shows this token only once.",
            ].join("\n"),
          );
        }),
      { quietLogs: flags.json || flags.tokenOnly },
    ),
  ),
);

const tokenListCommand = Command.make("list", {
  ...authLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List active personal access tokens without revealing them."),
  Command.withHandler((flags) =>
    runWithMcpClients(
      flags,
      (mcpClients) =>
        Effect.gen(function* () {
          const tokens = (yield* mcpClients.list).filter(
            (client) => client.credential === "personal-access-token",
          );
          if (flags.json) return yield* Console.log(yield* encodeTokenList(tokens));
          yield* Console.log(
            tokens.length === 0
              ? "No active personal access tokens."
              : tokens.map(formatToken).join("\n\n"),
          );
        }),
      { quietLogs: flags.json },
    ),
  ),
);

const tokenRevokeCommand = Command.make("revoke", {
  ...authLocationFlags,
  sessionId: Argument.String("id").pipe(
    Argument.withDescription("Token id to revoke, from `cocode auth token list`."),
    Argument.withSchema(AuthSessionId),
  ),
}).pipe(
  Command.withDescription("Revoke a personal access token."),
  Command.withHandler((flags) =>
    runWithMcpClients(
      flags,
      (mcpClients) =>
        mcpClients
          .revokePat(flags.sessionId)
          .pipe(
            Effect.flatMap((revoked) =>
              Console.log(
                revoked
                  ? `Revoked personal access token ${flags.sessionId}.`
                  : `No active personal access token ${flags.sessionId}.`,
              ),
            ),
          ),
      { quietLogs: false },
    ),
  ),
);

const tokenCommand = Command.make("token").pipe(
  Command.withDescription("Manage personal access tokens for outside agents on /mcp."),
  Command.withSubcommands([tokenCreateCommand, tokenListCommand, tokenRevokeCommand]),
);

export const authCommand = Command.make("auth").pipe(
  Command.withDescription("Manage the local auth control plane for headless deployments."),
  Command.withSubcommands([pairingCommand, sessionCommand, connectDeviceCommand, tokenCommand]),
);
