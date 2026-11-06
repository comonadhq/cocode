import type { ProviderDriverKind } from "@cocode/contracts";
import type { DistillBounds, DistillRestriction } from "@cocode/contracts/sharedContext";
import type { TrustedDistillQualification } from "@cocode/shared/sharedContext/routine";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

export const DISTILL_RUNTIME_INSTRUCTIONS = "Return JSON proposals only.";

export class DistillUnavailableError extends Schema.TaggedError<DistillUnavailableError>()(
  "DistillUnavailableError",
  {
    cause: Schema.optional(Schema.Defect()),
    reason: Schema.Literals([
      "model-unavailable",
      "restriction-unverifiable",
      "input-too-large",
      "timeout",
      "output-too-large",
      "process-failed",
      "profile-ineligible",
      "invalid-output",
    ]),
  },
) {}

export interface DistillRequest {
  readonly model: string;
  readonly prompt: string;
  readonly bounds: DistillBounds;
}

export interface DistillDriver {
  readonly enforced: ReadonlySet<DistillRestriction>;
  readonly bounds: DistillBounds;
  readonly availableModels: Effect.Effect<ReadonlySet<string>, DistillUnavailableError>;
  readonly run: (request: DistillRequest) => Effect.Effect<string, DistillUnavailableError>;
}

export type DistillDriverEntry =
  | { readonly kind: "available"; readonly driver: DistillDriver }
  | { readonly kind: "unsupported"; readonly reason: DistillUnavailableError["reason"] };

export class DistillDrivers extends Context.Service<
  DistillDrivers,
  {
    readonly resolve: (driver: ProviderDriverKind) => DistillDriverEntry;
    readonly qualifications: ReadonlyArray<TrustedDistillQualification>;
    readonly executionContext: "production" | "test";
  }
>()("@cocode/provider-core/server/distill/DistillDrivers") {}

export const productionDistillQualifications: ReadonlyArray<TrustedDistillQualification> = [];

export const unqualifiedDriversLayer = Layer.succeed(DistillDrivers, {
  resolve: () => ({ kind: "unsupported", reason: "restriction-unverifiable" }),
  qualifications: productionDistillQualifications,
  executionContext: "production",
});

export interface DistillProcessRequest {
  readonly binaryPath: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly stdin: string;
  readonly limits: Pick<DistillBounds, "maxInputBytes" | "maxOutputBytes" | "timeoutMs">;
}

/** The caller must trust the executable. Capability checks cannot constrain a malicious executable. */
export const runDistillProcess = Effect.fn("DistillProcess.run")(function* (
  request: DistillProcessRequest,
) {
  const bytes = new TextEncoder().encode(request.stdin);
  if (bytes.length > request.limits.maxInputBytes) {
    return yield* new DistillUnavailableError({ reason: "input-too-large" });
  }
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.gen(function* () {
    const child = yield* spawner.spawn(
      ChildProcess.make(request.binaryPath, request.args, {
        cwd: request.cwd,
        env: { ...request.env },
        extendEnv: false,
        shell: false,
        stdin: Stream.succeed(bytes),
        stdout: "pipe",
        stderr: "pipe",
        killSignal: "SIGKILL",
        forceKillAfter: 0,
      }),
    );
    let outputBytes = 0;
    let output = "";
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const pump = (stream: typeof child.stdout, retain: boolean) =>
      stream.pipe(
        Stream.runForEach((chunk) =>
          Effect.gen(function* () {
            outputBytes += chunk.length;
            if (outputBytes > request.limits.maxOutputBytes)
              return yield* new DistillUnavailableError({ reason: "output-too-large" });
            if (retain)
              output += yield* Effect.try({
                try: () => decoder.decode(chunk, { stream: true }),
                catch: (cause) => new DistillUnavailableError({ reason: "invalid-output", cause }),
              });
          }),
        ),
      );
    const [, , exitCode] = yield* Effect.all(
      [pump(child.stdout, true), pump(child.stderr, false), child.exitCode],
      { concurrency: "unbounded" },
    );
    if (exitCode !== 0) return yield* new DistillUnavailableError({ reason: "process-failed" });
    return (
      output +
      (yield* Effect.try({
        try: () => decoder.decode(),
        catch: (cause) => new DistillUnavailableError({ reason: "invalid-output", cause }),
      }))
    );
  }).pipe(
    Effect.scoped,
    Effect.catchTags({
      PlatformError: (cause) =>
        Effect.fail(new DistillUnavailableError({ reason: "process-failed", cause })),
    }),
    Effect.timeoutOrElse({
      duration: request.limits.timeoutMs,
      orElse: () => Effect.fail(new DistillUnavailableError({ reason: "timeout" })),
    }),
  );
});
