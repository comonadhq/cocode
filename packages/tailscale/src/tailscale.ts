// oxlint-disable-next-line effecttsgo/node-builtin-import -- FileSystem.remove cannot remove an empty directory nonrecursively.
import * as NodeFSP from "node:fs/promises";
import { ExecutionEnvironmentDescriptor } from "@cocode/contracts/environment";
import { isWindowsRenameLock } from "@cocode/shared/atomicWrite";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as NetService from "@cocode/shared/Net";
import { isLocalLoopbackHost, normalizeHostname } from "@cocode/shared/hostClassification";
import { isProcessAlive } from "@cocode/shared/serverRuntimeState";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

export const DEFAULT_TAILSCALE_SERVE_PORT = 443;
/**
 * Bounds `tailscale status` and `tailscale debug prefs`. Allows the 1.8-2.6 s
 * `tailscale status` has been measured at when CoCode spawns it on Windows.
 * A CLI that never answers takes longer than this to fail, because the kill
 * that follows the timeout also takes time (`taskkill` on Windows).
 */
const TAILSCALE_STATUS_TIMEOUT = Duration.millis(3_500);
/**
 * How long a probe killed on timeout gets to exit after SIGTERM before its
 * process group is SIGKILLed. Without it the spawner never escalates, so a group
 * member that ignores SIGTERM outlives the call. Short because the timeout error
 * only surfaces once cleanup finishes, and a healthy `tailscale` exits at once.
 */
const TAILSCALE_KILL_GRACE = Duration.millis(500);
const TAILSCALE_SERVE_TIMEOUT = Duration.seconds(10);
const TAILSCALE_PROBE_TIMEOUT = Duration.millis(2_500);

const tailscaleCommandForPlatform = (platform: NodeJS.Platform): "tailscale" | "tailscale.exe" =>
  platform === "win32" ? "tailscale.exe" : "tailscale";

const TailscaleCommandContext = {
  executable: Schema.Literals(["tailscale", "tailscale.exe"]),
  subcommand: Schema.Literals(["status", "serve", "debug"]),
  argumentCount: Schema.Number,
};

/**
 * Failure kinds we can name without quoting the CLI. Anything unrecognized
 * becomes "unknown" rather than falling back to raw text — stderr can contain
 * auth keys (`tskey-…`) and node names, and these labels are logged.
 */
export const TailscaleStderrDiagnostic = Schema.Literals([
  "no-existing-handler",
  "not-logged-in",
  "not-running",
  "permission-denied",
  "unsupported-target",
  "unknown",
]);
export type TailscaleStderrDiagnostic = typeof TailscaleStderrDiagnostic.Type;

const STDERR_DIAGNOSTIC_PATTERNS: ReadonlyArray<
  readonly [RegExp, Exclude<TailscaleStderrDiagnostic, "unknown">]
> = [
  [/handler does not exist/i, "no-existing-handler"],
  [/not logged in|logged out|needs? login/i, "not-logged-in"],
  // Only answers that confirm no daemon; a dial can also fail for want of permission. Windows
  // reports a missing service as its pipe not being found, without the usual prefix.
  [
    /doesn't appear to be running|tailscaled\.service not running|tailscale is stopped|tailscaled: the system cannot find the file specified|failed to connect to local tailscale[\s\S]*(connection refused|no such file or directory|cannot find the file)/i,
    "not-running",
  ],
  [/permission denied|access denied|must be root|operation not permitted/i, "permission-denied"],
  // The macOS apps, and tailscaled without SO_MARK, proxy only to localhost, 127.0.0.1 and ::1.
  [/doesn't support connecting to remote destinations/i, "unsupported-target"],
];

const stderrDiagnosticOf = (stderr: string): TailscaleStderrDiagnostic | undefined => {
  if (stderr.trim().length === 0) {
    return undefined;
  }
  return STDERR_DIAGNOSTIC_PATTERNS.find(([pattern]) => pattern.test(stderr))?.[1] ?? "unknown";
};

export class TailscaleCommandSpawnError extends Schema.TaggedError<TailscaleCommandSpawnError>()(
  "TailscaleCommandSpawnError",
  {
    ...TailscaleCommandContext,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to spawn tailscale ${this.subcommand}.`;
  }
}

class TailscaleCommandOutputError extends Schema.TaggedError<TailscaleCommandOutputError>()(
  "TailscaleCommandOutputError",
  {
    ...TailscaleCommandContext,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to read output from tailscale ${this.subcommand}.`;
  }
}

export class TailscaleCommandExitError extends Schema.TaggedError<TailscaleCommandExitError>()(
  "TailscaleCommandExitError",
  {
    ...TailscaleCommandContext,
    exitCode: Schema.Number,
    stdoutLength: Schema.optional(Schema.Number),
    stderrLength: Schema.Number,
    stderrDiagnostic: Schema.optional(TailscaleStderrDiagnostic),
  },
) {
  override get message(): string {
    return `tailscale ${this.subcommand} exited with code ${this.exitCode}.`;
  }
}

export class TailscaleCommandTimeoutError extends Schema.TaggedError<TailscaleCommandTimeoutError>()(
  "TailscaleCommandTimeoutError",
  {
    ...TailscaleCommandContext,
    timeoutMs: Schema.Number,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `tailscale ${this.subcommand} timed out after ${this.timeoutMs}ms.`;
  }
}

export type TailscaleCommandError =
  | TailscaleCommandSpawnError
  | TailscaleCommandOutputError
  | TailscaleCommandExitError
  | TailscaleCommandTimeoutError;

export class TailscaleStatusParseError extends Schema.TaggedError<TailscaleStatusParseError>()(
  "TailscaleStatusParseError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Failed to decode tailscale status JSON.";
  }
}

const TailscaleStatusSelf = Schema.Struct({
  DNSName: Schema.optional(Schema.Unknown),
  TailscaleIPs: Schema.optional(Schema.Unknown),
  CapMap: Schema.optional(Schema.Unknown),
});

const TailscaleStatusJson = Schema.Struct({
  BackendState: Schema.optional(Schema.Unknown),
  Self: Schema.optional(TailscaleStatusSelf),
});

export type TailscaleStatusJson = typeof TailscaleStatusJson.Type;

export interface TailscaleStatus {
  /**
   * `tailscale down` keeps `Self` from the last netmap, so the DNS name alone
   * does not mean the tailnet is reachable. `null` when the CLI omits BackendState.
   */
  readonly running: boolean | null;
  readonly magicDnsName: string | null;
  readonly tailnetIpv4Addresses: readonly string[];
  /**
   * `tailscale serve --https` needs the `https` capability, which the control
   * plane grants once the tailnet enables HTTPS certificates. `null` when the
   * CLI reports no capability map (older CLI), so callers still attempt serve.
   */
  readonly httpsServeEnabled: boolean | null;
}

const collectStdout = <E>(stream: Stream.Stream<Uint8Array, E>): Effect.Effect<string, E> =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (acc, chunk) => acc + chunk,
    ),
  );

const collectStderr = collectStdout;

const decodeTailscaleStatusJson = Schema.decodeEffect(Schema.fromJsonString(TailscaleStatusJson));

function normalizeMagicDnsName(status: TailscaleStatusJson): string | null {
  const dnsName = status.Self?.DNSName;
  if (typeof dnsName !== "string") {
    return null;
  }

  const normalized = dnsName.trim().replace(/\.$/u, "");
  return normalized.length > 0 ? normalized : null;
}

export function isTailscaleIpv4Address(address: string): boolean {
  const parts = address.split(".");
  if (parts.length !== 4) {
    return false;
  }
  const [first, second, third, fourth] = parts.map((part) => Number.parseInt(part, 10));
  if (
    first === undefined ||
    second === undefined ||
    third === undefined ||
    fourth === undefined ||
    [first, second, third, fourth].some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return false;
  }
  return first === 100 && second >= 64 && second <= 127;
}

export const parseTailscaleStatus = (
  rawStatusJson: string,
): Effect.Effect<TailscaleStatus, TailscaleStatusParseError> =>
  decodeTailscaleStatusJson(rawStatusJson).pipe(
    Effect.mapError((cause) => new TailscaleStatusParseError({ cause })),
    Effect.map((parsed) => {
      const rawIps = parsed.Self?.TailscaleIPs;
      const tailnetIpv4Addresses: Array<string> = [];
      if (Array.isArray(rawIps)) {
        for (const address of rawIps) {
          if (typeof address === "string" && isTailscaleIpv4Address(address)) {
            tailnetIpv4Addresses.push(address);
          }
        }
      }

      const capMap = parsed.Self?.CapMap;
      return {
        running: parsed.BackendState === undefined ? null : parsed.BackendState === "Running",
        magicDnsName: normalizeMagicDnsName(parsed),
        tailnetIpv4Addresses,
        httpsServeEnabled:
          typeof capMap === "object" && capMap !== null && !Array.isArray(capMap)
            ? Object.hasOwn(capMap, "https")
            : null,
      };
    }),
  );

const readTailscaleOutput = Effect.fn("tailscale.readTailscaleOutput")(function* (
  subcommand: "status" | "serve" | "debug",
  args: readonly string[],
) {
  const timeout = subcommand === "serve" ? TAILSCALE_SERVE_TIMEOUT : TAILSCALE_STATUS_TIMEOUT;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const hostPlatform = yield* HostProcess.Platform;
  const executable = tailscaleCommandForPlatform(hostPlatform);
  const commandContext = {
    executable,
    subcommand,
    argumentCount: args.length,
  };
  const command = ChildProcess.make(executable, [...args], {
    forceKillAfter: TAILSCALE_KILL_GRACE,
  });
  return yield* Effect.gen(function* () {
    const child = yield* spawner.spawn(command).pipe(
      Effect.mapError((cause) => new TailscaleCommandSpawnError({ ...commandContext, cause })),
      // Spawning can also fail as a defect rather than a typed error - a
      // non-directory entry on PATH makes node throw ENOTDIR synchronously.
      // `mapError` never sees that, so it would escape as an uncaught error.
      Effect.catchDefect((cause) =>
        Effect.fail(new TailscaleCommandSpawnError({ ...commandContext, cause })),
      ),
    );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        collectStdout(child.stdout),
        collectStderr(child.stderr),
        child.exitCode.pipe(Effect.map(Number)),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Effect.mapError((cause) => new TailscaleCommandOutputError({ ...commandContext, cause })),
    );
    if (exitCode !== 0) {
      return yield* new TailscaleCommandExitError({
        ...commandContext,
        exitCode,
        stdoutLength: stdout.length,
        stderrLength: stderr.length,
        ...(stderrDiagnosticOf(stderr) !== undefined
          ? { stderrDiagnostic: stderrDiagnosticOf(stderr) }
          : {}),
      });
    }
    return stdout;
  }).pipe(
    Effect.scoped,
    Effect.timeout(timeout),
    Effect.catchTags({
      TimeoutError: (cause) =>
        Effect.fail(
          new TailscaleCommandTimeoutError({
            ...commandContext,
            timeoutMs: Duration.toMillis(timeout),
            cause,
          }),
        ),
    }),
  );
});

export const readTailscaleStatus = readTailscaleOutput("status", ["status", "--json"]).pipe(
  Effect.flatMap(parseTailscaleStatus),
);

const TailscaleExitNodeJson = Schema.Struct({
  ExitNodeStatus: Schema.optional(Schema.Struct({ Online: Schema.optional(Schema.Unknown) })),
  Peer: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        ExitNode: Schema.optional(Schema.Unknown),
        HostName: Schema.optional(Schema.Unknown),
        DNSName: Schema.optional(Schema.Unknown),
      }),
    ),
  ),
});

const decodeTailscaleExitNodeJson = Schema.decodeEffect(
  Schema.fromJsonString(TailscaleExitNodeJson),
);

export interface TailscaleExitNode {
  readonly name: string | null;
  readonly online: boolean;
}

/**
 * `ExitNodeStatus` is present only while an exit node is in use, but it has no
 * name. The name comes from the peer marked `ExitNode: true`.
 */
const parseTailscaleExitNode = (
  rawStatusJson: string,
): Effect.Effect<TailscaleExitNode | null, TailscaleStatusParseError> =>
  decodeTailscaleExitNodeJson(rawStatusJson).pipe(
    Effect.mapError((cause) => new TailscaleStatusParseError({ cause })),
    Effect.map((parsed) => {
      if (parsed.ExitNodeStatus === undefined) return null;
      const peer = Object.values(parsed.Peer ?? {}).find(
        (candidate) => candidate.ExitNode === true,
      );
      // The DNS label is the tailnet machine name; HostName is the OS name and ignores renames.
      const dnsLabel = typeof peer?.DNSName === "string" ? (peer.DNSName.split(".")[0] ?? "") : "";
      const hostName = typeof peer?.HostName === "string" ? peer.HostName.trim() : "";
      return {
        name: dnsLabel || hostName || null,
        online: parsed.ExitNodeStatus.Online === true,
      };
    }),
  );

export const readTailscaleExitNode = readTailscaleOutput("status", ["status", "--json"]).pipe(
  Effect.flatMap(parseTailscaleExitNode),
);

const TailscalePrefsJson = Schema.Struct({
  RunSSH: Schema.optional(Schema.Unknown),
  WantRunning: Schema.optional(Schema.Unknown),
});

const decodeTailscalePrefsJson = Schema.decodeEffect(Schema.fromJsonString(TailscalePrefsJson));

/**
 * `tailscale status --json` does not report this for the local node. `tailscale
 * down` clears WantRunning but keeps RunSSH, so check both.
 */
const parseTailscaleSshEnabled = (
  rawPrefsJson: string,
): Effect.Effect<boolean, TailscaleStatusParseError> =>
  decodeTailscalePrefsJson(rawPrefsJson).pipe(
    Effect.mapError((cause) => new TailscaleStatusParseError({ cause })),
    Effect.map((prefs) => prefs.RunSSH === true && prefs.WantRunning !== false),
  );

export const readTailscaleSshEnabled = readTailscaleOutput("debug", ["debug", "prefs"]).pipe(
  Effect.flatMap(parseTailscaleSshEnabled),
);

export function buildTailscaleHttpsBaseUrl(input: {
  readonly magicDnsName: string;
  readonly servePort?: number;
}): string {
  const url = new URL(`https://${input.magicDnsName}`);
  const servePort = input.servePort ?? DEFAULT_TAILSCALE_SERVE_PORT;
  if (servePort !== DEFAULT_TAILSCALE_SERVE_PORT) {
    url.port = String(servePort);
  }
  url.pathname = "/";
  return url.toString();
}

const runTailscaleCommand = Effect.fn("tailscale.runTailscaleCommand")(function* (
  args: readonly string[],
  timeoutInput: Duration.Input,
): Effect.fn.Return<void, TailscaleCommandError, ChildProcessSpawner.ChildProcessSpawner> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const hostPlatform = yield* HostProcess.Platform;
  const executable = tailscaleCommandForPlatform(hostPlatform);
  const commandContext = {
    executable,
    subcommand: "serve" as const,
    argumentCount: args.length,
  };
  const timeout = Duration.fromInputUnsafe(timeoutInput);
  return yield* Effect.gen(function* () {
    const child = yield* spawner
      .spawn(ChildProcess.make(executable, args, { forceKillAfter: TAILSCALE_KILL_GRACE }))
      .pipe(
        Effect.mapError((cause) => new TailscaleCommandSpawnError({ ...commandContext, cause })),
        Effect.catchDefect((cause) =>
          Effect.fail(new TailscaleCommandSpawnError({ ...commandContext, cause })),
        ),
      );
    // An unread stdout pipe fills on a long success summary and blocks the child before it exits.
    const [, stderr, exitCode] = yield* Effect.all(
      [
        Stream.runDrain(child.stdout),
        collectStderr(child.stderr),
        child.exitCode.pipe(Effect.map(Number)),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Effect.mapError((cause) => new TailscaleCommandOutputError({ ...commandContext, cause })),
    );
    if (exitCode !== 0) {
      return yield* new TailscaleCommandExitError({
        ...commandContext,
        exitCode,
        stderrLength: stderr.length,
        ...(stderrDiagnosticOf(stderr) !== undefined
          ? { stderrDiagnostic: stderrDiagnosticOf(stderr) }
          : {}),
      });
    }
  }).pipe(
    Effect.scoped,
    Effect.timeout(timeout),
    Effect.catchTags({
      TimeoutError: (cause) =>
        Effect.fail(
          new TailscaleCommandTimeoutError({
            ...commandContext,
            timeoutMs: Duration.toMillis(timeout),
            cause,
          }),
        ),
    }),
  );
});

export class TailscaleServeHttpsDisabledError extends Schema.TaggedError<TailscaleServeHttpsDisabledError>()(
  "TailscaleServeHttpsDisabledError",
  {},
) {
  override get message(): string {
    return "Tailscale Serve needs HTTPS enabled on the tailnet. Enable HTTPS certificates at https://login.tailscale.com/admin/dns.";
  }
}

export const ensureTailscaleServe = Effect.fn("tailscale.ensureTailscaleServe")(function* (input: {
  readonly localPort: number;
  readonly servePort?: number;
  readonly localHost?: string;
}): Effect.fn.Return<
  void,
  TailscaleCommandError | TailscaleServeHttpsDisabledError,
  ChildProcessSpawner.ChildProcessSpawner
> {
  // Without the capability `tailscale serve` prints an enablement notice and exits 0, or blocks on
  // it, having configured nothing either way.
  const status = yield* Effect.option(readTailscaleStatus);
  if (Option.isSome(status) && status.value.httpsServeEnabled === false) {
    return yield* new TailscaleServeHttpsDisabledError();
  }
  const servePort = input.servePort ?? DEFAULT_TAILSCALE_SERVE_PORT;
  const localHost = input.localHost ?? "127.0.0.1";
  const urlHost =
    localHost.includes(":") && !localHost.startsWith("[") ? `[${localHost}]` : localHost;
  const args = ["serve", "--bg", `--https=${servePort}`, `http://${urlHost}:${input.localPort}`];
  return yield* runTailscaleCommand(args, TAILSCALE_SERVE_TIMEOUT);
});

/** Removes the web handler at `mount` on `servePort`, the root one Serve publishes by default. */
export const disableTailscaleServe = Effect.fn("tailscale.disableTailscaleServe")(function* (
  input: {
    readonly servePort?: number;
    readonly mount?: string;
  } = {},
): Effect.fn.Return<void, TailscaleCommandError, ChildProcessSpawner.ChildProcessSpawner> {
  return yield* runTailscaleCommand(
    [
      "serve",
      `--https=${input.servePort ?? DEFAULT_TAILSCALE_SERVE_PORT}`,
      `--set-path=${input.mount ?? "/"}`,
      "off",
    ],
    TAILSCALE_SERVE_TIMEOUT,
  );
});

const TailscaleServeConfigJson = Schema.Struct({
  TCP: Schema.optional(
    Schema.Record(Schema.String, Schema.Struct({ TCPForward: Schema.optional(Schema.String) })),
  ),
  Web: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        Handlers: Schema.optional(
          Schema.Record(Schema.String, Schema.Struct({ Proxy: Schema.optional(Schema.String) })),
        ),
      }),
    ),
  ),
});
const TailscaleServeStatusJson = Schema.Struct({
  ...TailscaleServeConfigJson.fields,
  Services: Schema.optional(Schema.Record(Schema.String, TailscaleServeConfigJson)),
  Foreground: Schema.optional(Schema.Record(Schema.String, TailscaleServeConfigJson)),
});
// A node without any Serve configuration prints `null`.
const decodeTailscaleServeStatusJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.NullOr(TailscaleServeStatusJson)),
);

const normalizeServeTargetHost = (hostname: string): string => {
  let address = normalizeHostname(hostname);
  // Compare IPv6 by value: 0:0:0:0:0:ffff:7f00:1 is ::ffff:7f00:1.
  if (address.includes(":") && URL.canParse(`http://[${address}]`)) {
    address = normalizeHostname(new URL(`http://[${address}]`).hostname);
  }
  // An IPv4-mapped address can be written as hex, such as ::ffff:7f00:1 for 127.0.0.1.
  const mapped = /^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/u.exec(address);
  if (mapped !== null) {
    const high = Number.parseInt(mapped[1]!, 16);
    const low = Number.parseInt(mapped[2]!, 16);
    address = [high >>> 8, high & 0xff, low >>> 8, low & 0xff].join(".");
  } else if (address.startsWith("::ffff:")) {
    address = address.slice("::ffff:".length);
  }
  if (address === "0.0.0.0") return "127.0.0.1";
  if (address === "::") return "::1";
  return address;
};

const expandProxy = (proxy: string) =>
  /^\d+$/u.test(proxy)
    ? `http://127.0.0.1:${proxy}`
    : proxy.startsWith("https+insecure://")
      ? `https://${proxy.slice("https+insecure://".length)}`
      : /^(?:https?:\/\/|unix:)/u.test(proxy)
        ? proxy
        : `http://${proxy}`;

const dialedHostPort = (url: string) => {
  const match = /^(https?|tcp):\/\/([^@/?#]*@)?(\[[^\]]*\]|[^/?#:]*)(?::(\d*))?([/?#].*)?$/iu.exec(
    url,
  );
  if (match === null) return undefined;
  const [, scheme = "", userInfo, host = "", port, suffix] = match;
  return {
    host,
    port: port || (scheme.toLowerCase() === "https" ? "443" : "80"),
    httpRoot:
      scheme.toLowerCase() === "http" &&
      userInfo === undefined &&
      (suffix === undefined || suffix === "/"),
  };
};

/** A handler at the root of a Serve port: this server's, or another with the loopback port it dials. */
export type TailscaleServeRootHolder =
  | { readonly ours: true }
  | { readonly ours: false; readonly loopback?: { readonly host: string; readonly port: number } };

/**
 * What answers at the root of `servePort` outside any Tailscale Service, where
 * `ensureTailscaleServe` publishes, or undefined when the status cannot be read.
 */
export const parseTailscaleServeRootHolders = (
  rawServeStatusJson: string,
  servePort: number,
  target: { readonly host: string; readonly port: number },
): ReadonlyArray<TailscaleServeRootHolder> | undefined => {
  const status = decodeTailscaleServeStatusJson(rawServeStatusJson);
  if (Option.isNone(status)) return undefined;
  const config = status.value ?? undefined;
  const tcp: ReadonlyArray<TailscaleServeRootHolder> =
    config?.TCP?.[String(servePort)]?.TCPForward === undefined ? [] : [{ ours: false }];
  const web = Object.entries(config?.Web ?? {}).flatMap(
    ([hostPort, site]): ReadonlyArray<TailscaleServeRootHolder> => {
      const root = site.Handlers?.["/"];
      if (Number(hostPort.slice(hostPort.lastIndexOf(":") + 1)) !== servePort || root === undefined)
        return [];
      if (root.Proxy === undefined) return [{ ours: false }];
      const dialed = dialedHostPort(expandProxy(root.Proxy));
      if (dialed === undefined) return [{ ours: false }];
      const host = normalizeServeTargetHost(dialed.host);
      const port = Number(dialed.port);
      if (
        dialed.httpRoot &&
        host === normalizeServeTargetHost(target.host) &&
        port === target.port
      ) {
        return [{ ours: true }];
      }
      return [
        isLocalLoopbackHost(host) ? { ours: false, loopback: { host, port } } : { ours: false },
      ];
    },
  );
  return [...tcp, ...web];
};

const readTailscaleServeRootHolders = (
  servePort: number,
  target: { readonly host: string; readonly port: number },
) =>
  readTailscaleOutput("serve", ["serve", "status", "--json"]).pipe(
    Effect.flatMap((status) => {
      const holders = parseTailscaleServeRootHolders(status, servePort, target);
      return holders === undefined
        ? Effect.fail(new TailscaleStatusParseError({ cause: "unreadable serve status" }))
        : Effect.succeed(holders);
    }),
  );

/**
 * Who holds the root of `servePort`: nobody, the server at `target`, only dead loopback ports (an
 * unclean exit leaves one), or another live server or app, whose route must be left alone.
 */
export const readTailscaleServeRootHolder = Effect.fn("tailscale.readTailscaleServeRootHolder")(
  function* (servePort: number, target: { readonly host: string; readonly port: number }) {
    const net = yield* NetService.NetService;
    const holders = yield* readTailscaleServeRootHolders(servePort, target);
    if (holders.length === 0) return "none" as const;
    const live = yield* Effect.forEach(
      holders.filter((holder) => !holder.ours),
      (holder) =>
        holder.loopback === undefined
          ? Effect.succeed(true)
          : net.hasListenerOnHost(holder.loopback.port, holder.loopback.host),
    );
    if (live.includes(true)) return "other" as const;
    return holders.some((holder) => holder.ours) ? ("ours" as const) : ("dead" as const);
  },
);

export const probeTailscaleHttpsEndpoint = Effect.fn("tailscale.probeTailscaleHttpsEndpoint")(
  function* (input: {
    readonly baseUrl: string;
    readonly environmentId: string;
    readonly timeout?: Duration.Input;
  }) {
    const client = yield* HttpClient.HttpClient;
    const descriptor = yield* Effect.gen(function* () {
      const url = new URL("/.well-known/cocode/environment", input.baseUrl);
      const response = yield* client
        .execute(HttpClientRequest.get(url.toString()))
        .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
      return yield* HttpClientResponse.schemaBodyJson(ExecutionEnvironmentDescriptor)(response);
    }).pipe(Effect.timeoutOption(input.timeout ?? TAILSCALE_PROBE_TIMEOUT));

    return Option.isSome(descriptor) && descriptor.value.environmentId === input.environmentId;
  },
  Effect.orElseSucceed(() => false),
);

export const TAILSCALE_SERVE_ROUTES_FILENAME = "tailscale-serve-routes.json";
const TAILSCALE_SERVE_LOCK_DIRNAME = "tailscale-serve-routes.lock";
const TAILSCALE_SERVE_LOCK_STALE_MS = 30_000;
const TAILSCALE_SERVE_LOCK_RETRY_DELAY = Duration.millis(20);
const TAILSCALE_SERVE_LOCK_MAX_ATTEMPTS = 1_000;

export interface TailscaleServeRoute {
  readonly servePort: number;
  readonly localHost: string;
  readonly localPort: number;
  readonly mount?: string;
}

export type TailscaleServeLease =
  | {
      readonly kind: "owned";
      readonly ownerId: string;
      readonly magicDnsName: string;
      readonly servePort: number;
      readonly mount: string;
      readonly localHost: string;
      readonly localPort: number;
    }
  | {
      readonly kind: "borrowed";
      readonly magicDnsName: string;
      readonly servePort: number;
      readonly mount: string;
      readonly localHost: string;
      readonly localPort: number;
    };

export type TailscaleServeRouteClosure = "closed" | "absent" | "held-by-other" | "stale" | "error";

export interface TailscaleServeSweepResult {
  readonly closed: number;
  readonly cleared: number;
  readonly retained: number;
  readonly skippedNoRecord: boolean;
}

const OwnedTailscaleServeRouteEntry = Schema.Struct({
  ownerId: Schema.String,
  magicDnsName: Schema.String,
  servePort: Schema.Int,
  mount: Schema.String,
  localHost: Schema.String,
  localPort: Schema.Int,
  state: Schema.Literals(["publishing", "owned"]),
});
type OwnedTailscaleServeRouteEntry = typeof OwnedTailscaleServeRouteEntry.Type;

export const OwnedTailscaleServeRoutesFile = Schema.Struct({
  version: Schema.Literal(1),
  routes: Schema.Array(OwnedTailscaleServeRouteEntry),
});
export type OwnedTailscaleServeRoutesFile = typeof OwnedTailscaleServeRoutesFile.Type;

const decodeOwnedTailscaleServeRoutes = Schema.decodeUnknownOption(
  Schema.fromJsonString(OwnedTailscaleServeRoutesFile),
);
const encodeOwnedTailscaleServeRoutes = Schema.encodeSync(
  Schema.fromJsonString(OwnedTailscaleServeRoutesFile),
);

const normalizeServeMount = (mount: string | undefined): string => {
  const trimmed = mount?.trim() ?? "";
  return trimmed.length === 0 ? "/" : trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
};

const routeSlotMatches = (
  entry: Pick<OwnedTailscaleServeRouteEntry, "magicDnsName" | "servePort" | "mount">,
  other: Pick<OwnedTailscaleServeRouteEntry, "magicDnsName" | "servePort" | "mount">,
): boolean =>
  entry.magicDnsName === other.magicDnsName &&
  entry.servePort === other.servePort &&
  entry.mount === other.mount;

export type TailscaleServeRouteMatch = "absent" | "matches" | "other";

/** Inspects whether `(magicDnsName, servePort, mount)` in live `tailscale serve status --json` dials `localHost:localPort`. */
export const inspectTailscaleServeRoute = (
  rawServeStatusJson: string,
  route: {
    readonly magicDnsName: string;
    readonly servePort: number;
    readonly mount: string;
    readonly localHost: string;
    readonly localPort: number;
  },
): TailscaleServeRouteMatch | undefined => {
  const decoded = decodeTailscaleServeStatusJson(rawServeStatusJson);
  if (Option.isNone(decoded)) return undefined;
  const config = decoded.value ?? undefined;
  if (config?.TCP?.[String(route.servePort)]?.TCPForward !== undefined) {
    return "other";
  }
  const expectedHost = normalizeHostname(route.magicDnsName);
  const expectedMount = normalizeServeMount(route.mount);
  const expectedTargetHost = normalizeServeTargetHost(route.localHost);
  for (const [hostPort, site] of Object.entries(config?.Web ?? {})) {
    const colon = hostPort.lastIndexOf(":");
    if (colon <= 0) continue;
    const siteHost = normalizeHostname(hostPort.slice(0, colon));
    const sitePort = Number(hostPort.slice(colon + 1));
    if (siteHost !== expectedHost || sitePort !== route.servePort) continue;
    const handler = site.Handlers?.[expectedMount];
    if (handler === undefined) return "absent";
    if (handler.Proxy === undefined) return "other";
    const dialed = dialedHostPort(expandProxy(handler.Proxy));
    if (dialed === undefined) return "other";
    const dialedHost = normalizeServeTargetHost(dialed.host);
    const dialedPort = Number(dialed.port);
    return dialed.httpRoot && dialedHost === expectedTargetHost && dialedPort === route.localPort
      ? "matches"
      : "other";
  }
  return "absent";
};

export class TailscaleServeOwnership extends Context.Service<
  TailscaleServeOwnership,
  {
    /** With no recorded route it spawns no `tailscale`, avoiding macOS privacy prompts. */
    readonly sweepRecorded: Effect.Effect<TailscaleServeSweepResult>;
    readonly publish: (
      route: TailscaleServeRoute,
    ) => Effect.Effect<
      TailscaleServeLease,
      TailscaleCommandError | TailscaleServeHttpsDisabledError | TailscaleStatusParseError
    >;
    readonly release: (lease: TailscaleServeLease) => Effect.Effect<TailscaleServeRouteClosure>;
  }
>()("@cocode/tailscale/tailscale/TailscaleServeOwnership") {}

const ensureTailscaleServeMount = Effect.fn("tailscale.ensureTailscaleServeMount")(
  function* (input: {
    readonly localHost: string;
    readonly localPort: number;
    readonly servePort: number;
    readonly mount: string;
  }): Effect.fn.Return<void, TailscaleCommandError, ChildProcessSpawner.ChildProcessSpawner> {
    const urlHost =
      input.localHost.includes(":") && !input.localHost.startsWith("[")
        ? `[${input.localHost}]`
        : input.localHost;
    const target = `http://${urlHost}:${input.localPort}`;
    const args =
      input.mount === "/"
        ? ["serve", "--bg", `--https=${input.servePort}`, target]
        : ["serve", "--bg", `--https=${input.servePort}`, `--set-path=${input.mount}`, target];
    return yield* runTailscaleCommand(args, TAILSCALE_SERVE_TIMEOUT);
  },
);

const parseServeLockOwnerPid = (entry: string): number | null => {
  const separator = entry.indexOf("-");
  if (separator <= 0) return null;
  const pid = Number(entry.slice(0, separator));
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
};

const isServeLockContention = (error: PlatformError.PlatformError): boolean => {
  const code = (error.reason.cause as NodeJS.ErrnoException | undefined)?.code;
  return (
    error.reason._tag === "AlreadyExists" ||
    error.reason._tag === "BadResource" ||
    code === "EEXIST" ||
    code === "ENOTEMPTY" ||
    isWindowsRenameLock(error)
  );
};

export const makeTailscaleServeOwnership = Effect.fn("tailscale.makeTailscaleServeOwnership")(
  function* (stateDir: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const hostPlatform = yield* HostProcess.Platform;
    const random = yield* SecureRandom.SecureRandom;
    const nextOwnerId = random.uuidV4();
    const runtimeServices = Layer.merge(
      Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Layer.succeed(HostProcess.Platform, hostPlatform),
    );
    const routesPath = path.join(stateDir, TAILSCALE_SERVE_ROUTES_FILENAME);
    const lockDir = path.join(stateDir, TAILSCALE_SERVE_LOCK_DIRNAME);
    const inProcessLock = yield* Semaphore.make(1);

    const removeEmptyLock = Effect.tryPromise({
      try: () => NodeFSP.rmdir(lockDir),
      catch: () => undefined,
    }).pipe(Effect.ignore);

    const releaseOwnedLock = (owner: string) =>
      fs
        .remove(path.join(lockDir, owner), { force: true })
        .pipe(Effect.ignore, Effect.andThen(removeEmptyLock));

    const acquireOwnedLock = Effect.gen(function* () {
      yield* fs.makeDirectory(stateDir, { recursive: true }).pipe(Effect.ignore);
      const owner = `${process.pid}-${yield* nextOwnerId}`;
      const candidate = path.join(stateDir, `.${TAILSCALE_SERVE_LOCK_DIRNAME}.${owner}`);
      yield* Effect.acquireRelease(
        fs
          .makeDirectory(candidate, { recursive: false })
          .pipe(Effect.andThen(fs.writeFileString(path.join(candidate, owner), ""))),
        () => fs.remove(candidate, { recursive: true, force: true }).pipe(Effect.ignore),
      );

      for (let attempt = 0; attempt < TAILSCALE_SERVE_LOCK_MAX_ATTEMPTS; attempt += 1) {
        const acquired = yield* Effect.acquireRelease(
          // Publish a populated directory atomically, with no ownerless acquisition window.
          fs.rename(candidate, lockDir),
          () => releaseOwnedLock(owner),
        ).pipe(
          Effect.as(true),
          Effect.catchIf(isServeLockContention, () => Effect.succeed(false)),
        );
        if (acquired) return true;

        const lockInfo = yield* fs.stat(lockDir).pipe(Effect.option);
        if (Option.isNone(lockInfo)) continue;
        if (lockInfo.value.type === "Directory") {
          const owners = yield* fs.readDirectory(lockDir).pipe(Effect.option);
          if (Option.isSome(owners)) {
            if (owners.value.length === 0) {
              yield* removeEmptyLock;
              const stillExists = yield* fs.exists(lockDir).pipe(Effect.orElseSucceed(() => true));
              if (!stillExists) continue;
            } else {
              let recovered = false;
              for (const entry of owners.value) {
                const pid = parseServeLockOwnerPid(entry);
                if (pid !== null && !isProcessAlive(pid)) {
                  yield* releaseOwnedLock(entry);
                  recovered = true;
                }
              }
              if (recovered) {
                yield* removeEmptyLock;
                continue;
              }
            }
          }
        } else {
          const nowMs = yield* Clock.currentTimeMillis;
          const mtimeMs = Option.map(lockInfo.value.mtime, (date) => date.getTime());
          if (Option.isSome(mtimeMs) && nowMs - mtimeMs.value > TAILSCALE_SERVE_LOCK_STALE_MS) {
            yield* fs.remove(lockDir, { force: true }).pipe(Effect.ignore);
            continue;
          }
        }
        yield* Effect.sleep(TAILSCALE_SERVE_LOCK_RETRY_DELAY);
      }

      yield* Effect.logWarning(
        "Timed out waiting for Tailscale Serve ownership lock; refusing to mutate Serve ownership without the lock.",
        { lockDir },
      );
      return false;
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "Could not acquire Tailscale Serve ownership lock; refusing to mutate Serve ownership without the lock.",
          { lockDir, cause },
        ).pipe(Effect.as(false)),
      ),
    );

    const withLock = <A, E, R>(
      effect: Effect.Effect<A, E, R>,
      onLockTimeout: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E, R> =>
      inProcessLock.withPermits(1)(
        Effect.scoped(
          Effect.gen(function* () {
            const held = yield* acquireOwnedLock;
            return held ? yield* effect : yield* onLockTimeout;
          }),
        ),
      );

    const readRoutes = Effect.gen(function* () {
      const exists = yield* fs.exists(routesPath).pipe(Effect.orElseSucceed(() => false));
      if (!exists) return [] as ReadonlyArray<OwnedTailscaleServeRouteEntry>;
      const raw = yield* fs.readFileString(routesPath).pipe(Effect.option);
      if (Option.isNone(raw)) return [] as ReadonlyArray<OwnedTailscaleServeRouteEntry>;
      const decoded = decodeOwnedTailscaleServeRoutes(raw.value);
      if (Option.isNone(decoded)) {
        yield* Effect.logWarning("Ignoring unreadable Tailscale Serve ownership file.", {
          routesPath,
        });
        return [] as ReadonlyArray<OwnedTailscaleServeRouteEntry>;
      }
      return decoded.value.routes;
    });

    const writeRoutes = Effect.fn("TailscaleServeOwnership.writeRoutes")(function* (
      routes: ReadonlyArray<OwnedTailscaleServeRouteEntry>,
    ) {
      if (routes.length === 0) {
        yield* fs.remove(routesPath, { force: true }).pipe(Effect.ignore);
        return;
      }
      yield* fs.makeDirectory(stateDir, { recursive: true });
      const nonce = yield* nextOwnerId;
      const tmpPath = path.join(stateDir, `${TAILSCALE_SERVE_ROUTES_FILENAME}.${nonce}.tmp`);
      const encoded = encodeOwnedTailscaleServeRoutes({ version: 1, routes });
      yield* fs.writeFileString(tmpPath, encoded);
      yield* fs.rename(tmpPath, routesPath);
    });

    const readLiveTailscaleState = Effect.all({
      status: readTailscaleStatus.pipe(Effect.provide(runtimeServices)),
      rawServeStatus: readTailscaleOutput("serve", ["serve", "status", "--json"]).pipe(
        Effect.provide(runtimeServices),
      ),
    });

    const sweepRecorded: TailscaleServeOwnership["Service"]["sweepRecorded"] = Effect.gen(
      function* () {
        const hasFile = yield* fs.exists(routesPath).pipe(Effect.orElseSucceed(() => false));
        const hasLock = yield* fs.exists(lockDir).pipe(Effect.orElseSucceed(() => false));
        if (!hasFile && !hasLock) {
          return { closed: 0, cleared: 0, retained: 0, skippedNoRecord: true };
        }
        return yield* withLock(
          Effect.gen(function* () {
            const routes = yield* readRoutes;
            if (routes.length === 0) {
              return { closed: 0, cleared: 0, retained: 0, skippedNoRecord: true };
            }
            const live = yield* readLiveTailscaleState.pipe(Effect.result);
            if (live._tag === "Failure") {
              yield* Effect.logWarning(
                "Could not verify live Tailscale Serve status during startup sweep; retaining recorded routes for retry.",
                { count: routes.length, cause: live.failure },
              );
              return { closed: 0, cleared: 0, retained: routes.length, skippedNoRecord: false };
            }
            const activeHost =
              live.success.status.magicDnsName === null
                ? null
                : normalizeHostname(live.success.status.magicDnsName);
            const remaining: Array<OwnedTailscaleServeRouteEntry> = [];
            let closed = 0;
            let cleared = 0;

            for (const entry of routes) {
              const match = inspectTailscaleServeRoute(live.success.rawServeStatus, entry);
              if (match === undefined) {
                yield* Effect.logWarning(
                  "Could not parse live Tailscale Serve status during startup sweep; retaining recorded route.",
                  {
                    magicDnsName: entry.magicDnsName,
                    servePort: entry.servePort,
                    mount: entry.mount,
                  },
                );
                remaining.push(entry);
                continue;
              }
              if (match === "absent" || match === "other") {
                cleared += 1;
                continue;
              }
              // Live route matches our recorded (magicDnsName, servePort, mount -> localHost:localPort).
              if (activeHost === null || entry.magicDnsName !== activeHost) {
                yield* Effect.logWarning(
                  "Tailscale MagicDNS hostname changed since CoCode recorded this Serve route; refusing to close the wrong host and retaining record.",
                  {
                    recordedHost: entry.magicDnsName,
                    activeHost,
                    servePort: entry.servePort,
                    mount: entry.mount,
                  },
                );
                remaining.push(entry);
                continue;
              }
              if (entry.state === "publishing") {
                yield* Effect.logWarning(
                  "Tailscale Serve route matches an interrupted CoCode publish attempt; retaining record instead of closing a potentially manual route.",
                  {
                    magicDnsName: entry.magicDnsName,
                    servePort: entry.servePort,
                    mount: entry.mount,
                  },
                );
                remaining.push(entry);
                continue;
              }
              const disableResult = yield* disableTailscaleServe({
                servePort: entry.servePort,
                mount: entry.mount,
              }).pipe(Effect.provide(runtimeServices), Effect.result);
              if (disableResult._tag === "Failure") {
                yield* Effect.logWarning(
                  "Failed to close CoCode-owned Tailscale Serve route; retaining record for retry.",
                  {
                    magicDnsName: entry.magicDnsName,
                    servePort: entry.servePort,
                    mount: entry.mount,
                    cause: disableResult.failure,
                  },
                );
                remaining.push(entry);
                continue;
              }
              closed += 1;
            }

            yield* writeRoutes(remaining).pipe(Effect.ignore);
            return {
              closed,
              cleared,
              retained: remaining.length,
              skippedNoRecord: false,
            };
          }),
          Effect.map(readRoutes, (routes) => ({
            closed: 0,
            cleared: 0,
            retained: routes.length,
            skippedNoRecord: false,
          })),
        );
      },
    ).pipe(Effect.withSpan("TailscaleServeOwnership.sweepRecorded"));

    const publish: TailscaleServeOwnership["Service"]["publish"] = Effect.fn(
      "TailscaleServeOwnership.publish",
    )(function* (route) {
      const mount = normalizeServeMount(route.mount);
      const localHost = normalizeServeTargetHost(route.localHost);
      return yield* withLock(
        Effect.gen(function* () {
          const status = yield* readTailscaleStatus.pipe(Effect.provide(runtimeServices));
          if (status.httpsServeEnabled === false) {
            return yield* new TailscaleServeHttpsDisabledError();
          }
          if (status.magicDnsName === null) {
            return yield* new TailscaleStatusParseError({
              cause: "Tailscale MagicDNS hostname is unavailable for Serve.",
            });
          }
          const magicDnsName = normalizeHostname(status.magicDnsName);
          const routes = yield* readRoutes;
          const slot = { magicDnsName, servePort: route.servePort, mount };
          const existingRecord = routes.find((entry) => routeSlotMatches(entry, slot));

          const preStatus = yield* readTailscaleOutput("serve", ["serve", "status", "--json"]).pipe(
            Effect.provide(runtimeServices),
            Effect.option,
          );
          if (
            existingRecord === undefined &&
            Option.isSome(preStatus) &&
            inspectTailscaleServeRoute(preStatus.value, {
              magicDnsName,
              servePort: route.servePort,
              mount,
              localHost,
              localPort: route.localPort,
            }) === "matches"
          ) {
            return {
              kind: "borrowed" as const,
              magicDnsName,
              servePort: route.servePort,
              mount,
              localHost,
              localPort: route.localPort,
            };
          }

          const ownerId = yield* nextOwnerId;
          const others = routes.filter((entry) => !routeSlotMatches(entry, slot));
          const alreadyOwnedSameTarget =
            existingRecord?.state === "owned" &&
            existingRecord.localHost === localHost &&
            existingRecord.localPort === route.localPort;
          const intentEntry: OwnedTailscaleServeRouteEntry = {
            ownerId,
            magicDnsName,
            servePort: route.servePort,
            mount,
            localHost,
            localPort: route.localPort,
            state: alreadyOwnedSameTarget ? "owned" : "publishing",
          };
          yield* writeRoutes([...others, intentEntry]).pipe(
            Effect.mapError((cause) => new TailscaleStatusParseError({ cause })),
          );

          const published = yield* ensureTailscaleServeMount({
            localHost: route.localHost,
            localPort: route.localPort,
            servePort: route.servePort,
            mount,
          }).pipe(Effect.provide(runtimeServices), Effect.result);

          if (published._tag === "Failure") {
            const postStatus = yield* readTailscaleOutput("serve", [
              "serve",
              "status",
              "--json",
            ]).pipe(Effect.provide(runtimeServices), Effect.option);
            const liveAfterFail = Option.isSome(postStatus)
              ? inspectTailscaleServeRoute(postStatus.value, {
                  magicDnsName,
                  servePort: route.servePort,
                  mount,
                  localHost,
                  localPort: route.localPort,
                })
              : undefined;
            if (liveAfterFail === "absent") {
              yield* writeRoutes(others).pipe(Effect.ignore);
            } else if (
              existingRecord !== undefined &&
              Option.isSome(postStatus) &&
              inspectTailscaleServeRoute(postStatus.value, existingRecord) === "matches"
            ) {
              yield* writeRoutes([...others, existingRecord]).pipe(Effect.ignore);
            }
            return yield* published.failure;
          }

          const ownedEntry: OwnedTailscaleServeRouteEntry = {
            ...intentEntry,
            state: "owned",
          };
          yield* writeRoutes([...others, ownedEntry]).pipe(
            Effect.mapError((cause) => new TailscaleStatusParseError({ cause })),
          );
          return {
            kind: "owned" as const,
            ownerId,
            magicDnsName,
            servePort: route.servePort,
            mount,
            localHost,
            localPort: route.localPort,
          };
        }),
        Effect.fail(
          new TailscaleStatusParseError({
            cause: "Timed out waiting for Tailscale Serve ownership lock.",
          }),
        ),
      );
    });

    const release: TailscaleServeOwnership["Service"]["release"] = Effect.fn(
      "TailscaleServeOwnership.release",
    )(function* (lease) {
      if (lease.kind === "borrowed") {
        return "held-by-other" as const;
      }
      return yield* withLock(
        Effect.gen(function* () {
          const routes = yield* readRoutes;
          const entry = routes.find((candidate) => candidate.ownerId === lease.ownerId);
          if (entry === undefined) {
            return "stale" as const;
          }
          const others = routes.filter((candidate) => candidate.ownerId !== lease.ownerId);
          const live = yield* readLiveTailscaleState.pipe(Effect.result);
          if (live._tag === "Failure") {
            yield* Effect.logWarning(
              "Could not verify live Tailscale Serve status during release; retaining record for next startup sweep.",
              { magicDnsName: entry.magicDnsName, servePort: entry.servePort, cause: live.failure },
            );
            return "error" as const;
          }
          const match = inspectTailscaleServeRoute(live.success.rawServeStatus, entry);
          if (match === undefined) {
            return "error" as const;
          }
          if (match === "absent") {
            yield* writeRoutes(others).pipe(Effect.ignore);
            return "absent" as const;
          }
          if (match === "other") {
            yield* writeRoutes(others).pipe(Effect.ignore);
            return "held-by-other" as const;
          }
          const activeHost =
            live.success.status.magicDnsName === null
              ? null
              : normalizeHostname(live.success.status.magicDnsName);
          if (activeHost === null || activeHost !== entry.magicDnsName) {
            yield* Effect.logWarning(
              "Tailscale MagicDNS hostname changed before release; retaining record instead of closing the wrong host.",
              { recordedHost: entry.magicDnsName, activeHost, servePort: entry.servePort },
            );
            return "held-by-other" as const;
          }
          const disableResult = yield* disableTailscaleServe({
            servePort: entry.servePort,
            mount: entry.mount,
          }).pipe(Effect.provide(runtimeServices), Effect.result);
          if (disableResult._tag === "Failure") {
            yield* Effect.logWarning(
              "Failed to close CoCode-owned Tailscale Serve route on shutdown; retaining record for retry.",
              {
                magicDnsName: entry.magicDnsName,
                servePort: entry.servePort,
                cause: disableResult.failure,
              },
            );
            return "error" as const;
          }
          yield* writeRoutes(others).pipe(Effect.ignore);
          return "closed" as const;
        }),
        Effect.succeed("error" as const),
      );
    });

    return {
      sweepRecorded,
      publish,
      release,
    };
  },
);

export const layerTailscaleServeOwnership = (stateDir: string) =>
  Layer.effect(TailscaleServeOwnership, makeTailscaleServeOwnership(stateDir));

const TAILSCALE_SERVE_REPAIR_INTERVAL = Duration.seconds(30);

export const manageTailscaleServe = Effect.fn("tailscale.manageTailscaleServe")(function* (input: {
  readonly localPort: number;
  readonly localHost: string;
  readonly servePort: number;
}) {
  const ownership = yield* TailscaleServeOwnership;
  const platform = yield* HostProcess.Platform;
  const leaseRef = yield* Ref.make<TailscaleServeLease | null>(null);
  const { localPort, localHost, servePort } = input;
  const readHolder = readTailscaleServeRootHolder(servePort, {
    host: localHost.replace(/^\[|\]$/gu, ""),
    port: localPort,
  });
  const publish = ownership
    .publish({ ...input, mount: "/" })
    .pipe(Effect.tap((lease) => Ref.set(leaseRef, lease)));
  const initial = yield* Effect.acquireRelease(
    Effect.gen(function* () {
      const holder = yield* readHolder.pipe(Effect.orElseSucceed(() => "unreadable" as const));
      if (holder === "other" || holder === "unreadable") {
        yield* Effect.logWarning(
          holder === "other"
            ? "Tailscale Serve left off; its port already serves another server or app"
            : "Tailscale Serve left off; its current routes could not be read",
          { localPort, servePort },
        );
        return "pending" as const;
      }
      return yield* publish.pipe(
        Effect.tap((lease) =>
          Effect.logInfo("Tailscale Serve configured", {
            localPort,
            servePort,
            leaseKind: lease.kind,
          }),
        ),
        Effect.as("published" as const),
        Effect.catch((cause) => {
          // A route an earlier run left on this port already reaches this server. Setting it
          // again can fail without a Tailscale operator while the route still serves.
          if (holder === "ours") {
            return Effect.succeed("published" as const);
          }
          // Only an install that cannot proxy to this host fails the same way every time.
          const permanent =
            cause._tag === "TailscaleCommandExitError" &&
            cause.stderrDiagnostic === "unsupported-target";
          return Effect.logWarning(
            permanent
              ? `Tailscale Serve left off; this Tailscale install can only proxy to localhost, not ${localHost}. Bind --host 127.0.0.1 or 0.0.0.0 instead`
              : "Failed to configure Tailscale Serve",
            { cause, localPort, servePort },
          ).pipe(Effect.as(permanent ? ("unsupported" as const) : ("pending" as const)));
        }),
      );
    }),
    () =>
      Ref.getAndSet(leaseRef, null).pipe(
        Effect.flatMap((lease) =>
          lease === null
            ? Effect.void
            : ownership.release(lease).pipe(
                Effect.tap((closure) =>
                  closure === "closed"
                    ? Effect.logInfo("Tailscale Serve disabled", { servePort })
                    : Effect.void,
                ),
                platform === "darwin"
                  ? (cleanup) => cleanup.pipe(Effect.interruptible, Effect.timeout("750 millis"))
                  : (cleanup) => cleanup,
                Effect.catch((cause) =>
                  Effect.logWarning("Failed to disable Tailscale Serve", {
                    cause,
                    servePort,
                  }),
                ),
              ),
        ),
      ),
  );
  if (initial === "unsupported") return false;
  yield* Effect.sleep(TAILSCALE_SERVE_REPAIR_INTERVAL).pipe(
    Effect.andThen(readHolder),
    Effect.flatMap((holder) =>
      holder === "none" || holder === "dead"
        ? publish.pipe(
            Effect.andThen(Effect.logInfo("Tailscale Serve repaired", { localPort, servePort })),
          )
        : Effect.void,
    ),
    Effect.ignore,
    Effect.forever,
    Effect.forkScoped,
  );
  return initial === "published";
});
