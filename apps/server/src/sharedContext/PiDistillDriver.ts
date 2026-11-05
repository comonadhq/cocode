import * as Distill from "@cocode/provider-core/server/distill";
import {
  DEFAULT_DISTILL_BOUNDS,
  REQUIRED_DISTILL_RESTRICTIONS,
} from "@cocode/shared/sharedContext/routine";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Config from "effect/Config";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const supportedVersion = "1.5.0";
const restrictionFlags = [
  "--no-tools",
  "--no-mcp",
  "--no-extensions",
  "--no-skills",
  "--no-prompt-templates",
  "--no-themes",
  "--no-context-files",
  "--no-approve",
  "--offline",
  "--no-session",
];
const requiredFlags = [...restrictionFlags, "--system-prompt", "--provider", "--model", "--print"];
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
export const PiDistillConfig = Schema.Struct({
  binaryPath: Schema.String.check(Schema.isNonEmpty()),
  baseUrl: Schema.String,
  modelId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)),
  runtimeSearchPath: Schema.optional(Schema.String),
});
export type PiDistillConfig = typeof PiDistillConfig.Type;
const decodeConfig = Schema.decodeEffect(PiDistillConfig, { onExcessProperty: "error" });
const decodeOperatorConfig = Schema.decodeEffect(Schema.fromJsonString(PiDistillConfig), {
  onExcessProperty: "error",
});
const boundKeys = [
  "maxInputBytes",
  "maxOutputBytes",
  "timeoutMs",
  "maxParallel",
  "maxInputsPerRun",
] as const;

// These flags constrain the Pi API, not the host OS. The executable and loopback endpoint remain trusted.
export const makePiDistillDriver = Effect.fn("PiDistillDriver.make")(function* (
  input: PiDistillConfig,
) {
  const config = yield* decodeConfig(input).pipe(
    Effect.mapError(
      (cause) => new Distill.DistillUnavailableError({ reason: "restriction-unverifiable", cause }),
    ),
  );
  const platform = yield* HostProcess.Platform;
  if (platform !== "darwin" && platform !== "linux")
    return yield* new Distill.DistillUnavailableError({ reason: "restriction-unverifiable" });
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const endpoint = yield* Effect.try({
    try: () => new URL(config.baseUrl),
    catch: (cause) =>
      new Distill.DistillUnavailableError({ reason: "restriction-unverifiable", cause }),
  });
  if (
    !path.isAbsolute(config.binaryPath) ||
    (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") ||
    (endpoint.hostname !== "127.0.0.1" && endpoint.hostname !== "[::1]") ||
    endpoint.username !== "" ||
    endpoint.password !== "" ||
    endpoint.search !== "" ||
    endpoint.hash !== ""
  ) {
    return yield* new Distill.DistillUnavailableError({ reason: "restriction-unverifiable" });
  }
  const binaryPath = yield* fs
    .realPath(config.binaryPath)
    .pipe(
      Effect.mapError(
        (cause) => new Distill.DistillUnavailableError({ reason: "model-unavailable", cause }),
      ),
    );
  const exactModel = `cocode-local/${config.modelId}`;
  const lock = yield* Semaphore.make(1);

  const isolated = Effect.fn("PiDistillDriver.isolated")(
    function* (request: {
      readonly prompt: string;
      readonly bounds: Distill.DistillDriver["bounds"];
      readonly generate: boolean;
    }) {
      const temporaryRoot = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-distill-pi-" });
      const root = yield* fs.realPath(temporaryRoot);
      const cwd = path.join(root, "workspace");
      const agentDir = path.join(root, "agent");
      yield* fs.chmod(root, 0o700);
      for (const directory of [cwd, agentDir]) {
        yield* fs.makeDirectory(directory);
        yield* fs.chmod(directory, 0o700);
      }
      const settings = {
        defaultProvider: "cocode-local",
        defaultModel: config.modelId,
        defaultProjectTrust: "never",
        defaultTools: [],
        retry: { enabled: false, maxRetries: 0, provider: { maxRetries: 0 } },
        compaction: { enabled: false },
        cacheWarming: "off",
        enableInstallTelemetry: false,
        packages: [],
        extensions: [],
        skills: [],
        prompts: [],
        themes: [],
      };
      const models = {
        providers: {
          "cocode-local": {
            baseUrl: endpoint.toString().replace(/\/$/, ""),
            api: "openai-completions",
            apiKey: "local-only",
            authHeader: false,
            models: [
              {
                id: config.modelId,
                name: config.modelId,
                reasoning: false,
                input: ["text"],
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                contextWindow: 131_072,
                maxTokens: request.bounds.maxOutputBytes,
                inputLimits: { maxRequestBytes: request.bounds.maxInputBytes },
                compat: {
                  supportsStore: false,
                  supportsDeveloperRole: false,
                  supportsReasoningEffort: false,
                  supportsUsageInStreaming: false,
                },
              },
            ],
          },
        },
      };
      for (const [name, value] of [
        ["settings.json", settings],
        ["models.json", models],
      ] as const) {
        const file = path.join(agentDir, name);
        yield* fs.writeFileString(file, encodeJson(value));
        yield* fs.chmod(file, 0o600);
      }
      const env = {
        PI_CODING_AGENT_DIR: agentDir,
        PI_OFFLINE: "1",
        PI_TELEMETRY: "0",
        PI_SKIP_VERSION_CHECK: "1",
        PATH: config.runtimeSearchPath ?? "/usr/bin:/bin",
        TMPDIR: cwd,
        LANG: "C.UTF-8",
      };
      const probe = (args: ReadonlyArray<string>) =>
        Distill.runDistillProcess({
          binaryPath,
          args: [...restrictionFlags, ...args],
          cwd,
          env,
          stdin: "",
          limits: {
            maxInputBytes: 0,
            maxOutputBytes: 65_536,
            timeoutMs: Math.min(request.bounds.timeoutMs, 10_000),
          },
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      const version = yield* probe(["--version"]);
      if (version.trim() !== supportedVersion)
        return yield* new Distill.DistillUnavailableError({ reason: "restriction-unverifiable" });
      const help = yield* probe(["--help"]);
      if (!requiredFlags.every((flag) => new RegExp(`(?:^|\\s)${flag}(?=[\\s,=<]|$)`).test(help)))
        return yield* new Distill.DistillUnavailableError({ reason: "restriction-unverifiable" });
      if (!request.generate) return "";
      return yield* Distill.runDistillProcess({
        binaryPath,
        args: [
          ...restrictionFlags,
          "--print",
          "--provider",
          "cocode-local",
          "--model",
          config.modelId,
          "--system-prompt",
          `<cocode-distill-runtime>${Distill.DISTILL_RUNTIME_INSTRUCTIONS}</cocode-distill-runtime>`,
        ],
        cwd,
        env,
        stdin: request.prompt,
        limits: request.bounds,
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
    },
    Effect.scoped,
    Effect.catchTags({
      PlatformError: (cause) =>
        Effect.fail(new Distill.DistillUnavailableError({ reason: "process-failed", cause })),
    }),
  );

  const driver: Distill.DistillDriver = {
    bounds: DEFAULT_DISTILL_BOUNDS,
    enforced: new Set(REQUIRED_DISTILL_RESTRICTIONS),
    availableModels: isolated({ prompt: "", bounds: DEFAULT_DISTILL_BOUNDS, generate: false }).pipe(
      Effect.as(new Set([exactModel])),
    ),
    run: Effect.fn("PiDistillDriver.run")(function* (request) {
      if (request.model !== exactModel)
        return yield* new Distill.DistillUnavailableError({ reason: "model-unavailable" });
      if (boundKeys.some((key) => request.bounds[key] > DEFAULT_DISTILL_BOUNDS[key]))
        return yield* new Distill.DistillUnavailableError({ reason: "profile-ineligible" });
      if (new TextEncoder().encode(request.prompt).length > request.bounds.maxInputBytes)
        return yield* new Distill.DistillUnavailableError({ reason: "input-too-large" });
      return yield* isolated({
        prompt: request.prompt,
        bounds: request.bounds,
        generate: true,
      }).pipe(
        lock.withPermits(1),
        Effect.timeoutOrElse({
          duration: request.bounds.timeoutMs,
          orElse: () => Effect.fail(new Distill.DistillUnavailableError({ reason: "timeout" })),
        }),
      );
    }),
  };
  return driver;
});

export const layer = Layer.effect(
  Distill.DistillDrivers,
  Effect.gen(function* () {
    const configured = yield* Config.String("COCODE_SHARED_CONTEXT_DISTILL_PI").pipe(
      Config.option,
      Effect.mapError(
        (cause) =>
          new Distill.DistillUnavailableError({ reason: "restriction-unverifiable", cause }),
      ),
    );
    const driver = Option.isNone(configured)
      ? null
      : yield* decodeOperatorConfig(configured.value).pipe(
          Effect.mapError(
            (cause) =>
              new Distill.DistillUnavailableError({ reason: "restriction-unverifiable", cause }),
          ),
          Effect.flatMap(makePiDistillDriver),
        );
    return Distill.DistillDrivers.of({
      resolve: (key) =>
        key === "pi" && driver !== null
          ? { kind: "available", driver }
          : { kind: "unsupported", reason: "restriction-unverifiable" },
      qualifications: Distill.productionDistillQualifications,
      executionContext: "production",
    });
  }),
);
