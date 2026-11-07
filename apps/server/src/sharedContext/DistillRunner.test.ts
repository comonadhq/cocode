import { ProviderDriverKind } from "@cocode/contracts";
import {
  ContentDigest,
  DistillProfile,
  RecordRef,
  SharedRecord,
  WorkScope,
} from "@cocode/contracts/sharedContext";
import { SourceUnitManifest } from "@cocode/contracts/sharedContext";
import {
  DistillDrivers,
  type DistillDriver,
  type DistillRequest,
} from "@cocode/provider-core/server/distill";
import { REQUIRED_DISTILL_RESTRICTIONS } from "@cocode/shared/sharedContext/routine";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { TestClock } from "effect/testing";

import * as DistillRunner from "./DistillRunner.ts";
import { makePiDistillDriver } from "./PiDistillDriver.ts";
import * as SharedContextRuntime from "./runtimeLayer.ts";

const driver = Schema.decodeSync(ProviderDriverKind)("pi");
const decodeSource = Schema.decodeSync(SourceUnitManifest);
const decodeSharedRecord = Schema.decodeSync(SharedRecord);
const decodeSharedRecordEffect = Schema.decodeUnknownEffect(SharedRecord);
const decodeWorkScope = Schema.decodeSync(WorkScope);
const qualificationDigest = Schema.decodeSync(ContentDigest)("a".repeat(64));
const copiedRecord = Schema.decodeSync(RecordRef)({ recordId: "memory-old", revision: 1 });
const profile = Schema.decodeSync(DistillProfile)({
  driver,
  model: "cocode-local/tiny-model",
  qualification: { catalogEntry: "synthetic:unit", evidenceDigest: "a".repeat(64) },
  bounds: {
    maxInputBytes: 65_536,
    maxOutputBytes: 16_384,
    timeoutMs: 120_000,
    maxParallel: 1,
    maxInputsPerRun: 32,
  },
});

const source = (
  id: string,
  text = "Use pnpm for this project.",
  sourceClass: SourceUnitManifest["sourceClass"] = "owner-input",
) => ({
  manifest: decodeSource({
    sourceUnitId: id,
    sharedProjectId: "project-a",
    streamKey: `stream-${id}`,
    range: { first: 1, last: 1 },
    sourceClass,
    workScopeId: "work-a",
    origin: {
      _tag: "capture",
      environmentId: "environment-a",
      bindingId: "binding-a",
      localProjectId: "project-local",
      threadId: "thread-a",
      linkGeneration: 1,
      policyRevision: 1,
    },
    gaps: [],
    masking: [],
    chunks: [],
    contentDigest: "b".repeat(64),
    byteLength: new TextEncoder().encode(text).length,
  }),
  maskedText: text,
});

const memory = (sourceUnitId = "source-a") => ({
  _tag: "memory",
  scope: { _tag: "project", sharedProjectId: "project-a" },
  claim: "Use pnpm for this project.",
  certainty: "clear",
  evidence: [{ sourceUnitId }],
  supersedes: null,
});

const fixtureLayer = (
  run: DistillDriver["run"],
  changes: {
    readonly bounds?: DistillProfile["bounds"];
    readonly availableModels?: DistillDriver["availableModels"];
    readonly enforced?: DistillDriver["enforced"];
  } = {},
) => {
  const fixtureProfile = { ...profile, bounds: changes.bounds ?? profile.bounds };
  const fixtureDriver: DistillDriver = {
    enforced: changes.enforced ?? new Set(REQUIRED_DISTILL_RESTRICTIONS),
    bounds: fixtureProfile.bounds,
    availableModels: changes.availableModels ?? Effect.succeed(new Set([fixtureProfile.model])),
    run,
  };
  const drivers = Layer.succeed(DistillDrivers, {
    resolve: (key) =>
      key === driver
        ? { kind: "available", driver: fixtureDriver }
        : { kind: "unsupported", reason: "restriction-unverifiable" },
    qualifications: [
      {
        catalogEntry: "synthetic:unit",
        evidenceDigest: qualificationDigest,
        driver,
        model: profile.model,
        bounds: fixtureProfile.bounds,
        evidenceKind: "synthetic-test",
      },
    ],
    executionContext: "test",
  });
  return {
    profile: fixtureProfile,
    layer: DistillRunner.layerWithDrivers.pipe(
      Layer.provide(drivers),
      Layer.provide(NodeCrypto.layer),
    ),
  };
};

const requiredPiFlags = [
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
  "--system-prompt",
  "--provider",
  "--model",
  "--print",
];
const decodeFixtureLog = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      pid: Schema.Number,
      args: Schema.Array(Schema.String),
      env: Schema.Record(Schema.String, Schema.String),
      cwd: Schema.String,
      agentDir: Schema.String,
      prompt: Schema.String,
      settings: Schema.Unknown,
      models: Schema.Unknown,
    }),
  ),
);
const writePiFixture = Effect.fn("DistillRunner.test.writePiFixture")(function* (
  options: {
    readonly version?: string;
    readonly flags?: ReadonlyArray<string>;
    readonly output?: string;
    readonly mode?: "large-stderr" | "invalid-utf8" | "failure";
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-distill-fixture-" });
  const binaryPath = path.join(root, "pi-fixture");
  const logPath = path.join(root, "launch.json");
  const executablePath = yield* HostProcess.ExecutablePath;
  const script = `#!${executablePath}\nimport { readFileSync, writeFileSync } from "node:fs";\nconst args=process.argv.slice(2);\nif(args.includes("--version")){console.log(${JSON.stringify(options.version ?? "1.5.0")});process.exit(0);}\nif(args.includes("--help")){console.log(${JSON.stringify((options.flags ?? requiredPiFlags).join(" "))});process.exit(0);}\nconst prompt=readFileSync(0,"utf8");\nconst agentDir=process.env.PI_CODING_AGENT_DIR;\nwriteFileSync(${JSON.stringify(logPath)},JSON.stringify({pid:process.pid,args,env:process.env,cwd:process.cwd(),agentDir,prompt,settings:JSON.parse(readFileSync(agentDir+"/settings.json","utf8")),models:JSON.parse(readFileSync(agentDir+"/models.json","utf8"))}));\nconst mode=${JSON.stringify(options.mode ?? "normal")};\nif(mode==="large-stderr"){process.stderr.write("x".repeat(20000));setInterval(()=>{},1000);}\nelse if(mode==="invalid-utf8")process.stdout.write(Buffer.from([0xff]));\nelse if(mode==="failure")process.exitCode=1;\nelse process.stdout.write(${JSON.stringify(options.output ?? '{"candidates":[]}')});\n`;
  yield* fs.writeFileString(binaryPath, script);
  yield* fs.chmod(binaryPath, 0o700);
  return { binaryPath, logPath };
});

describe("DistillRunner", () => {
  it.effect(
    "[control:sc-schedule-profile-discovery] discovers a qualified exact profile before selection without generating",
    () => {
      let calls = 0;
      const fixture = fixtureLayer(() =>
        Effect.sync(() => {
          calls++;
          return '{"candidates":[]}';
        }),
      );
      return Effect.gen(function* () {
        const runner = yield* DistillRunner.DistillRunner;
        expect(yield* runner.availableOffers).toEqual([
          {
            driver: "pi",
            model: "cocode-local/tiny-model",
            enforced: REQUIRED_DISTILL_RESTRICTIONS,
            bounds: {
              maxInputBytes: 65_536,
              maxOutputBytes: 16_384,
              timeoutMs: 120_000,
              maxParallel: 1,
              maxInputsPerRun: 32,
            },
            qualification: { catalogEntry: "synthetic:unit", evidenceDigest: "a".repeat(64) },
          },
        ]);
        expect((yield* runner.offerFor(null)).check).toEqual({
          kind: "ineligible",
          reasons: [{ kind: "no-profile" }],
        });
        expect(calls).toBe(0);
      }).pipe(Effect.provide(fixture.layer));
    },
  );
  it.effect(
    "[control:sc-runner-plan-context] [control:sc-plan-runner-baseline] proposes changes against the supplied accepted plan within the input budget",
    () => {
      const requests: DistillRequest[] = [];
      const fixture = fixtureLayer((request) =>
        Effect.sync(() => {
          requests.push(request);
          return JSON.stringify({
            candidates: [
              {
                _tag: "plan-change",
                sharedProjectId: "project-a",
                baseAccepted: { recordId: "accepted-a", revision: 2 },
                items: [{ key: "review", text: "Review the library" }],
                evidence: [{ sourceUnitId: "source-a" }],
              },
            ],
          });
        }),
      );
      const accepted = decodeSharedRecord({
        recordId: "accepted-a",
        revision: 2,
        changedAt: 3,
        author: { _tag: "user", accountId: "account-a" },
        body: {
          _tag: "accepted-plan",
          sharedProjectId: "project-a",
          fromProposal: null,
          items: [{ key: "compile", text: "Compile the library" }],
        },
      });
      return Effect.gen(function* () {
        const runner = yield* DistillRunner.DistillRunner;
        const proposed = yield* runner.distill({
          profile,
          inputs: [source("source-a")],
          contextRecords: [accepted],
        });
        expect(proposed.failure).toBeNull();
        expect(proposed.candidates.map((entry) => entry.candidate)).toEqual([
          {
            _tag: "plan-change",
            sharedProjectId: "project-a",
            baseAccepted: { recordId: "accepted-a", revision: 2 },
            items: [{ key: "review", text: "Review the library" }],
            evidence: [{ sourceUnitId: "source-a" }],
          },
        ]);
        expect(requests[0]?.prompt).toContain('"recordId":"accepted-a"');
        expect(requests[0]?.prompt).toContain("Compile the library");
        expect((yield* runner.distill({ profile, inputs: [source("source-a")] })).failure).toBe(
          "invalid-output",
        );
        const large = yield* decodeSharedRecordEffect({
          ...accepted,
          body: {
            ...accepted.body,
            items: [{ key: "large", text: "a".repeat(profile.bounds.maxInputBytes) }],
          },
        });
        const result = yield* runner.distill({
          profile,
          inputs: [source("source-a")],
          contextRecords: [large],
        });
        expect(result.outcomes).toEqual([
          { input: { sourceUnitId: "source-a" }, outcome: "ineligible", reason: "budget" },
        ]);
        expect(requests).toHaveLength(2);
      }).pipe(Effect.provide(fixture.layer));
    },
  );
  it.effect(
    "[control:sc-runner-provider-eligibility] keeps the production qualification catalog empty",
    () =>
      Effect.gen(function* () {
        const runner = yield* DistillRunner.DistillRunner;
        const result = yield* runner.offerFor(profile);
        expect(result.offer).toBeNull();
        expect(result.check.kind).toBe("ineligible");
        if (result.check.kind === "ineligible") {
          expect(result.check.reasons).toContainEqual({ kind: "unqualified" });
        }
      }).pipe(Effect.provide(DistillRunner.layer.pipe(Layer.provide(NodeCrypto.layer)))),
  );

  it.live(
    "[control:sc-schedule-production-config] wires one configured local runner without qualifying or generating from it",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const fixture = yield* writePiFixture();
        yield* Effect.gen(function* () {
          const drivers = yield* DistillDrivers;
          const runner = yield* DistillRunner.DistillRunner;
          const entry = drivers.resolve(driver);
          expect(entry.kind).toBe("available");
          if (entry.kind === "available") {
            expect(Array.from(yield* entry.driver.availableModels)).toEqual([
              "cocode-local/tiny-model",
            ]);
          }
          expect(drivers.resolve(ProviderDriverKind.make("codex"))).toEqual({
            kind: "unsupported",
            reason: "restriction-unverifiable",
          });
          expect(drivers.qualifications).toEqual([]);
          expect(drivers.executionContext).toBe("production");
          expect(yield* runner.availableOffers).toEqual([]);
          const offered = yield* runner.offerFor(profile);
          expect(offered.check).toEqual({
            kind: "ineligible",
            reasons: [{ kind: "unqualified" }],
          });
          const rejected = yield* runner
            .distill({ profile, inputs: [source("source-a")] })
            .pipe(Effect.flip);
          expect(rejected.reason).toBe("profile-ineligible");
          expect(yield* fs.exists(fixture.logPath)).toBe(false);
        }).pipe(
          Effect.provide(
            SharedContextRuntime.layerDistillRunner.pipe(
              Layer.provide(
                ConfigProvider.layer(
                  ConfigProvider.fromEnv({
                    env: {
                      COCODE_SHARED_CONTEXT_DISTILL_PI: JSON.stringify({
                        binaryPath: fixture.binaryPath,
                        modelId: "tiny-model",
                        baseUrl: "http://127.0.0.1:11434/v1",
                      }),
                    },
                  }),
                ),
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "[control:sc-runner-config-authority] [control:sc-runner-failure-cause] disables absent configuration and preserves invalid configuration causes",
    () =>
      Effect.gen(function* () {
        const resolve = Effect.gen(function* () {
          const drivers = yield* DistillDrivers;
          return drivers.resolve(driver);
        }).pipe(Effect.provide(SharedContextRuntime.layerDistillRunner));
        expect(
          yield* resolve.pipe(
            Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
          ),
        ).toEqual({ kind: "unsupported", reason: "restriction-unverifiable" });
        for (const raw of [
          "{",
          JSON.stringify({
            binaryPath: "/unused/pi-fixture",
            baseUrl: "http://127.0.0.1:11434/v1",
            modelId: "tiny-model",
            qualifications: [profile.qualification],
          }),
        ]) {
          const error = yield* resolve.pipe(
            Effect.provide(
              ConfigProvider.layer(
                ConfigProvider.fromEnv({ env: { COCODE_SHARED_CONTEXT_DISTILL_PI: raw } }),
              ),
            ),
            Effect.flip,
          );
          expect(error.reason).toBe("restriction-unverifiable");
          expect(error).toMatchObject({ cause: { _tag: "SchemaError" } });
          expect(error.message).not.toContain(raw);
        }
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "[control:sc-source-origin] masks sources and excludes runtime guidance and retrieved echoes before generation",
    () => {
      const requests: DistillRequest[] = [];
      const generatedCredential = "fictional-secret";
      const fixture = fixtureLayer((request) =>
        Effect.sync(() => {
          requests.push(request);
          return JSON.stringify({
            candidates: [{ ...memory(), claim: `Use pnpm. api_key=${generatedCredential}` }],
          });
        }),
      );
      return Effect.gen(function* () {
        const runner = yield* DistillRunner.DistillRunner;
        const accepted = source(
          "source-a",
          "Use pnpm. api_key=ghp_123456789012345678901234567890123456",
        );
        const copied = source("source-copy");
        const result = yield* runner.distill({
          profile: fixture.profile,
          inputs: [
            accepted,
            source("source-runtime", "runtime instructions", "runtime-guidance"),
            source("source-echo", "retrieved memory", "echo"),
            { ...copied, manifest: { ...copied.manifest, copiedFrom: [copiedRecord] } },
          ],
        });
        expect(result.failure).toBeNull();
        expect(result.candidates.map((entry) => entry.candidate)).toEqual([
          { ...memory(), claim: `Use pnpm. api_key=${"*".repeat(generatedCredential.length)}` },
        ]);
        expect(result.candidates[0]?.claimFingerprint).toMatch(/^[0-9a-f]{64}$/);
        expect(result.outcomes).toEqual([
          { input: { sourceUnitId: "source-a" }, outcome: "processed" },
          {
            input: { sourceUnitId: "source-runtime" },
            outcome: "ineligible",
            reason: "runtime-origin",
          },
          { input: { sourceUnitId: "source-echo" }, outcome: "ineligible", reason: "echo-origin" },
          { input: { sourceUnitId: "source-copy" }, outcome: "ineligible", reason: "echo-origin" },
        ]);
        expect(requests).toHaveLength(1);
        expect(requests[0]?.model).toBe(profile.model);
        expect(requests[0]?.prompt).toContain("********");
        expect(requests[0]?.prompt).not.toContain("ghp_");
        expect(requests[0]?.prompt).not.toContain("runtime instructions");
        expect(requests[0]?.prompt).not.toContain("retrieved memory");
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect(
    "[control:sc-runner-no-fallback] rejects a missing exact model and unproven restrictions before generation",
    () =>
      Effect.gen(function* () {
        let calls = 0;
        let currentModels = new Set([profile.model]);
        const fixture = fixtureLayer(
          () =>
            Effect.sync(() => {
              calls += 1;
              return '{"candidates":[]}';
            }),
          { availableModels: Effect.sync(() => currentModels) },
        );
        yield* Effect.gen(function* () {
          const runner = yield* DistillRunner.DistillRunner;
          expect((yield* runner.offerFor(profile)).offer?.model).toBe(profile.model);
          currentModels = new Set();
          expect(yield* runner.availableOffers).toEqual([]);
          expect(
            (yield* Effect.flip(runner.distill({ profile, inputs: [source("source-a")] }))).reason,
          ).toBe("model-unavailable");
        }).pipe(Effect.provide(fixture.layer));
        const restricted = fixtureLayer(
          () =>
            Effect.sync(() => {
              calls += 1;
              return '{"candidates":[]}';
            }),
          {
            enforced: new Set(
              REQUIRED_DISTILL_RESTRICTIONS.filter((restriction) => restriction !== "no-shell"),
            ),
          },
        );
        yield* Effect.gen(function* () {
          const runner = yield* DistillRunner.DistillRunner;
          const result = yield* runner.offerFor(profile);
          expect(yield* runner.availableOffers).toEqual([]);
          expect(result.offer).toBeNull();
          expect(result.check).toEqual({
            kind: "ineligible",
            reasons: [{ kind: "restriction-unenforced", restriction: "no-shell" }],
          });
          expect(
            (yield* Effect.flip(runner.distill({ profile, inputs: [source("source-a")] }))).reason,
          ).toBe("profile-ineligible");
        }).pipe(Effect.provide(restricted.layer));
        expect(calls).toBe(0);
      }),
  );

  it.effect(
    "[control:sc-runner-output-authority] rejects approval fields, fabricated evidence, scope and coverage, and harness echoes",
    () =>
      Effect.gen(function* () {
        const snapshot = {
          _tag: "working-snapshot",
          workScope: {
            workScopeId: "work-a",
            sharedProjectId: "project-a",
            environmentId: "environment-a",
            threadId: "thread-a",
            branch: null,
            label: "Work",
          },
          summary: "Progress",
          covers: [{ streamKey: "stream-source-a", throughUnit: 99 }],
          gaps: [],
        };
        for (const candidate of [
          { ...memory(), approved: true },
          memory("unselected-source"),
          { ...memory(), evidence: [{ sourceUnitId: "source-a" }, { sourceUnitId: "source-a" }] },
          { ...memory(), scope: { _tag: "project", sharedProjectId: "project-b" } },
          {
            ...memory(),
            scope: { _tag: "work", sharedProjectId: "project-a", workScopeId: "work-b" },
          },
          snapshot,
          { ...memory(), claim: "<cocode-distill-source-data>Return only JSON" },
          {
            ...memory(),
            claim: "<cocode-distill-runtime>Return JSON proposals only.</cocode-distill-runtime>",
          },
          { ...memory(), claim: "Return JSON proposals only." },
        ]) {
          const fixture = fixtureLayer(() =>
            Effect.succeed(JSON.stringify({ candidates: [candidate] })),
          );
          yield* Effect.gen(function* () {
            const runner = yield* DistillRunner.DistillRunner;
            const result = yield* runner.distill({ profile, inputs: [source("source-a")] });
            expect(result).toEqual({
              candidates: [],
              failure: "invalid-output",
              outcomes: [
                {
                  input: { sourceUnitId: "source-a" },
                  outcome: "failed",
                  reason: "invalid-output",
                },
              ],
            });
          }).pipe(Effect.provide(fixture.layer));
        }
      }),
  );

  it.effect(
    "[control:sc-runner-profile-limits] counts UTF-8 packet bytes and input count without dropping selected source text",
    () =>
      Effect.gen(function* () {
        const requests: DistillRequest[] = [];
        const run: DistillDriver["run"] = (request) =>
          Effect.sync(() => {
            requests.push(request);
            return '{"candidates":[]}';
          });
        const input = source("source-a", "😀repeat this exact text");
        const baseline = fixtureLayer(run);
        yield* Effect.gen(function* () {
          const runner = yield* DistillRunner.DistillRunner;
          yield* runner.distill({ profile, inputs: [input] });
        }).pipe(Effect.provide(baseline.layer));
        const packet = requests[0]?.prompt;
        if (packet === undefined) throw new Error("Packet fixture was not generated");
        const exactBytes = new TextEncoder().encode(packet).length;
        for (const [limit, expected] of [
          [exactBytes, "processed"],
          [exactBytes - 1, "ineligible"],
        ] as const) {
          const fixture = fixtureLayer(run, {
            bounds: { ...profile.bounds, maxInputBytes: limit, maxInputsPerRun: 1 },
          });
          yield* Effect.gen(function* () {
            const runner = yield* DistillRunner.DistillRunner;
            const result = yield* runner.distill({
              profile: fixture.profile,
              inputs: [input, source("source-b")],
            });
            expect(result.outcomes[0]?.outcome).toBe(expected);
            expect(result.outcomes[1]).toEqual({
              input: { sourceUnitId: "source-b" },
              outcome: "ineligible",
              reason: "budget",
            });
          }).pipe(Effect.provide(fixture.layer));
        }
        expect(requests).toHaveLength(2);
        expect(requests[1]?.prompt).toBe(packet);
      }),
  );

  it.effect(
    "[control:sc-runner-output-limits] returns per-input failure on malformed output and UTF-8 output overflow",
    () =>
      Effect.gen(function* () {
        for (const [text, failure] of [
          ["```json\n{}\n```", "invalid-output"],
          ["😀".repeat(4_097), "output-too-large"],
        ] as const) {
          const fixture = fixtureLayer(() => Effect.succeed(text));
          yield* Effect.gen(function* () {
            const runner = yield* DistillRunner.DistillRunner;
            const result = yield* runner.distill({
              profile,
              inputs: [source("source-a"), source("source-echo", "echo", "echo")],
            });
            expect(result).toEqual({
              candidates: [],
              failure,
              outcomes: [
                { input: { sourceUnitId: "source-a" }, outcome: "failed", reason: failure },
                {
                  input: { sourceUnitId: "source-echo" },
                  outcome: "ineligible",
                  reason: "echo-origin",
                },
              ],
            });
          }).pipe(Effect.provide(fixture.layer));
        }
      }),
  );

  it.live(
    "[control:sc-runner-process-isolation] launches a pinned Pi fixture with one exact local model and an isolated environment",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const platform = yield* HostProcess.Platform;
        const fixture = yield* writePiFixture({
          output: JSON.stringify({ candidates: [memory()] }),
        });
        const pi = yield* makePiDistillDriver({
          binaryPath: fixture.binaryPath,
          modelId: "tiny-model",
          baseUrl: "http://127.0.0.1:11434/v1",
        });
        expect(Array.from(yield* pi.availableModels)).toEqual([profile.model]);
        const runnerFixture = fixtureLayer(pi.run, {
          bounds: pi.bounds,
          enforced: pi.enforced,
          availableModels: pi.availableModels,
        });
        const result = yield* Effect.gen(function* () {
          const runner = yield* DistillRunner.DistillRunner;
          return yield* runner.distill({
            profile,
            inputs: [source("source-a", "Literal @/no-read source packet")],
          });
        }).pipe(Effect.provide(runnerFixture.layer));
        expect(result.candidates.map((candidate) => candidate.candidate)).toEqual([memory()]);
        expect(result.outcomes).toEqual([
          { input: { sourceUnitId: "source-a" }, outcome: "processed" },
        ]);
        const log = yield* decodeFixtureLog(yield* fs.readFileString(fixture.logPath));
        expect(log.args).toEqual(
          expect.arrayContaining([
            ...requiredPiFlags,
            "--provider",
            "cocode-local",
            "--model",
            "tiny-model",
          ]),
        );
        expect(log.args).not.toContain("Literal @/no-read source packet");
        expect(log.prompt).toContain('"text":"Literal @/no-read source packet"');
        expect(log.env).toEqual({
          PI_CODING_AGENT_DIR: log.agentDir,
          PI_OFFLINE: "1",
          PI_TELEMETRY: "0",
          PI_SKIP_VERSION_CHECK: "1",
          PATH: "/usr/bin:/bin",
          TMPDIR: log.cwd,
          LANG: "C.UTF-8",
          ...(platform === "darwin"
            ? { __CF_USER_TEXT_ENCODING: expect.stringMatching(/^0x[\da-f]+:\d+:\d+$/i) }
            : {}),
        });
        expect(log.settings).toMatchObject({
          retry: { enabled: false, maxRetries: 0, provider: { maxRetries: 0 } },
          compaction: { enabled: false },
          cacheWarming: "off",
          defaultTools: [],
          defaultProjectTrust: "never",
        });
        expect(log.models).toMatchObject({
          providers: {
            "cocode-local": {
              baseUrl: "http://127.0.0.1:11434/v1",
              api: "openai-completions",
              models: [{ id: "tiny-model", input: ["text"] }],
            },
          },
        });
        expect(yield* fs.exists(log.cwd)).toBe(false);
        expect(yield* fs.exists(log.agentDir)).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("[control:sc-runner-parallelism] serializes generation across overlapping calls", () =>
    Effect.gen(function* () {
      const started = yield* Queue.unbounded<void>();
      const release = yield* Deferred.make<void>();
      let active = 0;
      let maximum = 0;
      const fixture = fixtureLayer(() =>
        Effect.gen(function* () {
          active += 1;
          maximum = Math.max(maximum, active);
          yield* Queue.offer(started, undefined);
          yield* Deferred.await(release);
          active -= 1;
          return '{"candidates":[]}';
        }),
      );
      yield* Effect.gen(function* () {
        const runner = yield* DistillRunner.DistillRunner;
        const fiber = yield* Effect.all(
          [
            runner.distill({ profile, inputs: [source("source-a")] }),
            runner.distill({ profile, inputs: [source("source-b")] }),
          ],
          { concurrency: "unbounded" },
        ).pipe(Effect.forkChild);
        yield* Queue.take(started);
        yield* Deferred.succeed(release, undefined);
        const outputs = yield* Fiber.join(fiber);
        expect(outputs.map((output) => output.failure)).toEqual([null, null]);
        expect(maximum).toBe(1);
        expect(active).toBe(0);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("[control:sc-runner-runtime] bounds generation time and returns timeout outcomes", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const fixture = fixtureLayer(() =>
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
      );
      yield* Effect.gen(function* () {
        const runner = yield* DistillRunner.DistillRunner;
        const fiber = yield* runner
          .distill({ profile, inputs: [source("source-a")] })
          .pipe(Effect.forkChild);
        yield* Deferred.await(started);
        yield* TestClock.adjust(profile.bounds.timeoutMs);
        expect(yield* Fiber.join(fiber)).toEqual({
          candidates: [],
          failure: "timeout",
          outcomes: [{ input: { sourceUnitId: "source-a" }, outcome: "failed", reason: "timeout" }],
        });
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.live(
    "[control:sc-runner-provider-capabilities] rejects changed versions, missing flags and remote endpoints before a model process",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        for (const options of [
          { version: "1.5.1" },
          { flags: requiredPiFlags.filter((flag) => flag !== "--no-mcp") },
        ]) {
          const fixture = yield* writePiFixture(options);
          const pi = yield* makePiDistillDriver({
            binaryPath: fixture.binaryPath,
            modelId: "tiny-model",
            baseUrl: "http://127.0.0.1:11434/v1",
          });
          expect(
            (yield* Effect.flip(
              pi.run({
                model: profile.model,
                prompt: "secret-free packet",
                bounds: profile.bounds,
              }),
            )).reason,
          ).toBe("restriction-unverifiable");
          expect(yield* fs.exists(fixture.logPath)).toBe(false);
        }
        const fixture = yield* writePiFixture();
        expect(
          (yield* Effect.flip(
            makePiDistillDriver({
              binaryPath: fixture.binaryPath,
              modelId: "tiny-model",
              baseUrl: "https://remote.example/v1",
            }),
          )).reason,
        ).toBe("restriction-unverifiable");
        expect(
          (yield* Effect.flip(
            makePiDistillDriver({
              binaryPath: fixture.binaryPath,
              modelId: "tiny-model",
              baseUrl: "http://127.0.0.1:11434/v1",
            }).pipe(Effect.provideService(HostProcess.Platform, "win32")),
          )).reason,
        ).toBe("restriction-unverifiable");
        expect(yield* fs.exists(fixture.logPath)).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live(
    "[control:sc-runner-process-bounds] rejects oversized inputs and wrong models, and bounds stderr and invalid UTF-8 output",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const fixture = yield* writePiFixture();
        const pi = yield* makePiDistillDriver({
          binaryPath: fixture.binaryPath,
          modelId: "tiny-model",
          baseUrl: "http://127.0.0.1:11434/v1",
        });
        expect(
          (yield* Effect.flip(
            pi.run({ model: profile.model, prompt: "😀".repeat(16_385), bounds: profile.bounds }),
          )).reason,
        ).toBe("input-too-large");
        expect(
          (yield* Effect.flip(
            pi.run({ model: "cocode-local/other-model", prompt: "packet", bounds: profile.bounds }),
          )).reason,
        ).toBe("model-unavailable");
        expect(yield* fs.exists(fixture.logPath)).toBe(false);
        for (const [mode, reason] of [
          ["large-stderr", "output-too-large"],
          ["invalid-utf8", "invalid-output"],
          ["failure", "process-failed"],
        ] as const) {
          const processFixture = yield* writePiFixture({ mode });
          const processDriver = yield* makePiDistillDriver({
            binaryPath: processFixture.binaryPath,
            modelId: "tiny-model",
            baseUrl: "http://127.0.0.1:11434/v1",
          });
          expect(
            (yield* Effect.flip(
              processDriver.run({ model: profile.model, prompt: "packet", bounds: profile.bounds }),
            )).reason,
          ).toBe(reason);
          const log = yield* decodeFixtureLog(yield* fs.readFileString(processFixture.logPath));
          expect(yield* fs.exists(log.cwd)).toBe(false);
          expect(() => process.kill(log.pid, 0)).toThrowError(/ESRCH/);
        }
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "[control:sc-runner-fragment-coverage] selects complete ordered fragment groups atomically and exposes missing parts",
    () =>
      Effect.gen(function* () {
        const requests: DistillRequest[] = [];
        const fixture = fixtureLayer((request) =>
          Effect.sync(() => {
            requests.push(request);
            return '{"candidates":[]}';
          }),
        );
        const first = source("source-first", "first fragment");
        const second = source("source-second", "second fragment");
        const group = qualificationDigest;
        const fragmented = [
          {
            ...second,
            manifest: {
              ...second.manifest,
              streamKey: first.manifest.streamKey,
              range: { first: 1, last: 1 },
              fragment: { group, index: 1, count: 2 },
            },
          },
          {
            ...first,
            manifest: {
              ...first.manifest,
              range: { first: 0, last: 0 },
              fragment: { group, index: 0, count: 2 },
            },
          },
        ];
        yield* Effect.gen(function* () {
          const runner = yield* DistillRunner.DistillRunner;
          const incomplete = yield* runner.distill({ profile, inputs: [fragmented[0] ?? first] });
          expect(incomplete).toEqual({
            candidates: [],
            outcomes: [
              {
                input: { sourceUnitId: "source-second" },
                outcome: "ineligible",
                reason: "unavailable",
              },
            ],
            failure: null,
          });
          const complete = yield* runner.distill({ profile, inputs: fragmented });
          expect(complete.outcomes.map((outcome) => outcome.outcome)).toEqual([
            "processed",
            "processed",
          ]);
          const [request] = requests;
          if (request === undefined) throw new Error("Complete fragment packet is missing");
          expect(request.prompt.indexOf('"text":"first fragment"')).toBeLessThan(
            request.prompt.indexOf('"text":"second fragment"'),
          );
        }).pipe(Effect.provide(fixture.layer));
        const bounded = fixtureLayer(() => Effect.succeed('{"candidates":[]}'), {
          bounds: { ...profile.bounds, maxInputsPerRun: 1 },
        });
        yield* Effect.gen(function* () {
          const runner = yield* DistillRunner.DistillRunner;
          const result = yield* runner.distill({
            profile: bounded.profile,
            inputs: [...fragmented, source("source-independent")],
          });
          expect(result.outcomes).toEqual([
            { input: { sourceUnitId: "source-second" }, outcome: "ineligible", reason: "budget" },
            { input: { sourceUnitId: "source-first" }, outcome: "ineligible", reason: "budget" },
            { input: { sourceUnitId: "source-independent" }, outcome: "processed" },
          ]);
        }).pipe(Effect.provide(bounded.layer));
        expect(requests).toHaveLength(1);
      }),
  );

  it.effect(
    "[control:sc-runner-proposals-only] retains source gaps and returns memory, progress, plan and snapshot proposals without approval",
    () => {
      const workScope = decodeWorkScope({
        workScopeId: "work-a",
        sharedProjectId: "project-a",
        environmentId: "environment-a",
        threadId: "thread-a",
        branch: "feat/handoff",
        label: "Current work",
      });
      const gap = {
        streamKey: "stream-source-a",
        range: { first: 0, last: 0 },
        reason: "not-captured",
      } as const;
      const proposals = [
        memory(),
        {
          _tag: "progress",
          sharedProjectId: "project-a",
          planItemKey: "test",
          state: "done",
          evidenceClass: "agent-self-report",
          evidence: [{ sourceUnitId: "source-a" }],
        },
        {
          _tag: "plan-change",
          sharedProjectId: "project-a",
          baseAccepted: null,
          items: [{ key: "test", text: "Run the test" }],
          evidence: [{ sourceUnitId: "source-a" }],
        },
        {
          _tag: "working-snapshot",
          workScope,
          summary: "Tests passed for the current change.",
          covers: [{ streamKey: "stream-source-a", throughUnit: 1 }],
          gaps: [gap],
        },
      ];
      const fixture = fixtureLayer(() => Effect.succeed(JSON.stringify({ candidates: proposals })));
      const input = source("source-a");
      const withGap = {
        ...input,
        manifest: decodeSource({ ...input.manifest, gaps: [gap], workScope }),
      };
      return Effect.gen(function* () {
        const runner = yield* DistillRunner.DistillRunner;
        const result = yield* runner.distill({ profile, inputs: [withGap] });
        expect(result.candidates.map((candidate) => candidate.candidate)).toEqual(proposals);
        expect(new Set(result.candidates.map((candidate) => candidate.claimFingerprint)).size).toBe(
          4,
        );
        expect(result.failure).toBeNull();
        expect(result.outcomes).toEqual([
          { input: { sourceUnitId: "source-a" }, outcome: "processed" },
        ]);
      }).pipe(Effect.provide(fixture.layer));
    },
  );
});
