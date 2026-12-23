/** Vite proxies the backend, so only the web port needs a share mapping. */

import {
  buildTailscaleHttpsBaseUrl,
  disableTailscaleServe,
  ensureTailscaleServe,
  readTailscaleServeRootHolder,
  readTailscaleStatus,
  type TailscaleCommandError,
  type TailscaleServeHttpsDisabledError,
  type TailscaleStatusParseError,
  type TailscaleStderrDiagnostic,
} from "@cocode/tailscale";
import * as NetService from "@cocode/shared/Net";
import { normalizeHostname } from "@cocode/shared/hostClassification";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

/** Log fixed diagnostics; tailscale stderr can contain auth keys and node names. */
const DIAGNOSTIC_EXPLANATIONS: Record<TailscaleStderrDiagnostic, string | undefined> = {
  "no-existing-handler": "no mapping existed for that port",
  "not-running": "the Tailscale daemon is not running",
  "not-logged-in": "this machine is not logged into a tailnet — run `tailscale up`",
  "permission-denied": "permission denied — `tailscale serve` may need elevated privileges",
  "unsupported-target": "this Tailscale install can only proxy to localhost",
  unknown: undefined,
};

const explainCommandFailure = (
  error: TailscaleCommandError | TailscaleServeHttpsDisabledError,
): string | undefined =>
  error._tag === "TailscaleServeHttpsDisabledError"
    ? "HTTPS is not enabled on this tailnet — enable HTTPS certificates at https://login.tailscale.com/admin/dns"
    : error._tag === "TailscaleCommandExitError" && error.stderrDiagnostic !== undefined
      ? (DIAGNOSTIC_EXPLANATIONS[error.stderrDiagnostic] ?? "run the command by hand to see why")
      : undefined;

export class TailscaleUnavailableError extends Schema.TaggedError<TailscaleUnavailableError>()(
  "TailscaleUnavailableError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "could not talk to tailscale";
  }

  get hint(): string {
    return "Is Tailscale installed and tailscaled running? Try `tailscale status` — or drop --share and open the printed localhost URL.";
  }
}

export class TailnetNameMissingError extends Schema.TaggedError<TailnetNameMissingError>()(
  "TailnetNameMissingError",
  {},
) {
  override get message(): string {
    return "this machine has no tailnet DNS name";
  }

  get hint(): string {
    return "Run `tailscale up` and make sure MagicDNS is enabled.";
  }
}

export class DevServeFailedError extends Schema.TaggedError<DevServeFailedError>()(
  "DevServeFailedError",
  {
    stage: Schema.Literals(["read-existing", "clear-existing", "serve"]),
    webPort: Schema.Number,
    explanation: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    const port = String(this.webPort);
    const base = {
      "read-existing": `could not read the existing mapping for port ${port}`,
      "clear-existing": `could not clear the existing mapping for port ${port}`,
      serve: `could not serve port ${port} on the tailnet`,
    }[this.stage];
    return this.explanation ? `${base}: ${this.explanation}` : base;
  }

  get hint(): undefined {
    return undefined;
  }
}

export class DevServePortTakenError extends Schema.TaggedError<DevServePortTakenError>()(
  "DevServePortTakenError",
  { webPort: Schema.Number },
) {
  override get message(): string {
    return `tailnet port ${this.webPort} already serves another server or app`;
  }

  get hint(): string {
    return "Pick another port with COCODE_PORT_OFFSET.";
  }
}

export type DevShareError =
  | TailscaleUnavailableError
  | TailnetNameMissingError
  | DevServeFailedError
  | DevServePortTakenError;

interface DevShareInput {
  readonly webPort: number;
  readonly localTarget?: { readonly port: number; readonly host: string };
}

interface DevServeCleanupResult {
  readonly cleared: boolean;
  readonly explanation?: string | undefined;
  readonly cause?: TailscaleCommandError | TailscaleStatusParseError | undefined;
}

const localServeTarget = (input: DevShareInput) =>
  input.localTarget ?? { port: input.webPort, host: "localhost" };

const clearDevServeRoot = (
  webPort: number,
): Effect.Effect<DevServeCleanupResult, never, ChildProcessSpawner.ChildProcessSpawner> =>
  disableTailscaleServe({ servePort: webPort }).pipe(
    Effect.as({ cleared: true } as const),
    Effect.catch((error: TailscaleCommandError) =>
      Effect.succeed(
        error._tag === "TailscaleCommandExitError" &&
          error.stderrDiagnostic === "no-existing-handler"
          ? ({ cleared: true } as const)
          : ({
              cleared: false,
              ...(explainCommandFailure(error) !== undefined
                ? { explanation: explainCommandFailure(error) }
                : {}),
              cause: error,
            } as const),
      ),
    ),
  );

const readDevServeHolder = (input: DevShareInput) => {
  const target = localServeTarget(input);
  return readTailscaleServeRootHolder(input.webPort, {
    port: target.port,
    host: normalizeHostname(target.host),
  });
};

export const unshareDevServer = Effect.fn("devShare.unshareDevServer")(function* (
  input: DevShareInput,
): Effect.fn.Return<
  DevServeCleanupResult,
  never,
  ChildProcessSpawner.ChildProcessSpawner | NetService.NetService
> {
  const holder = yield* Effect.result(readDevServeHolder(input));
  if (Result.isFailure(holder)) {
    return {
      cleared: false,
      explanation: "could not verify the current Serve target",
      cause: holder.failure,
    };
  }
  return holder.success === "ours" ? yield* clearDevServeRoot(input.webPort) : { cleared: true };
}, Effect.uninterruptible);

export interface DevShareResult {
  readonly url: string;
  readonly host: string;
}

/**
 * Publishes `webPort` on the tailnet. The tailnet port always matches the web
 * port so the URL is stable; `localTarget` points it at the backend instead
 * when the backend serves a built client (`--built`).
 */
export const shareDevServer = Effect.fn("devShare.shareDevServer")(function* (
  input: DevShareInput,
) {
  const status = yield* readTailscaleStatus.pipe(
    Effect.mapError((error) => new TailscaleUnavailableError({ cause: error })),
  );
  if (status.magicDnsName === null) {
    return yield* new TailnetNameMissingError();
  }

  const holder = yield* readDevServeHolder(input).pipe(
    Effect.mapError((cause) => {
      const explanation =
        cause._tag === "TailscaleStatusParseError" ? undefined : explainCommandFailure(cause);
      return new DevServeFailedError({
        stage: "read-existing",
        webPort: input.webPort,
        ...(explanation === undefined ? {} : { explanation }),
        cause,
      });
    }),
  );
  const target = localServeTarget(input);
  const net = yield* NetService.NetService;
  if (
    holder === "other" ||
    (holder === "ours" &&
      (yield* net.hasListenerOnHost(target.port, normalizeHostname(target.host))))
  ) {
    return yield* new DevServePortTakenError({ webPort: input.webPort });
  }

  if (holder !== "none") {
    const cleared = yield* clearDevServeRoot(input.webPort);
    if (!cleared.cleared) {
      return yield* new DevServeFailedError({
        stage: "clear-existing",
        webPort: input.webPort,
        ...(cleared.explanation !== undefined ? { explanation: cleared.explanation } : {}),
        ...(cleared.cause !== undefined ? { cause: cleared.cause } : {}),
      });
    }
  }

  // Vite's localhost can bind only ::1; a 127.0.0.1 proxy target would return 502.
  yield* ensureTailscaleServe({
    localPort: target.port,
    servePort: input.webPort,
    localHost: target.host,
  }).pipe(
    Effect.mapError((error) => {
      const explanation = explainCommandFailure(error);
      return new DevServeFailedError({
        stage: "serve",
        webPort: input.webPort,
        ...(explanation !== undefined ? { explanation } : {}),
        cause: error,
      });
    }),
  );

  return {
    url: buildTailscaleHttpsBaseUrl({
      magicDnsName: status.magicDnsName,
      servePort: input.webPort,
    }),
    host: status.magicDnsName,
  } satisfies DevShareResult;
});
