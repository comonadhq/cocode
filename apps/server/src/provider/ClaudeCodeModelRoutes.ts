import {
  type ModelInfo,
  resolveSettings,
  type SettingSource,
} from "@anthropic-ai/claude-agent-sdk";
import { fromLenientJson } from "@cocode/shared/schemaJson";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { claudeLocalSettingsDirectory } from "./Drivers/ClaudeHome.ts";
import { type ClaudeModelCatalog, withClaudeCodeModelRoutes } from "./ClaudeModelCatalog.ts";

const ROUTING_ENV_PREFIXES = [
  "ANTHROPIC_",
  "CLAUDE_CODE_USE_",
  "AWS_",
  "CLOUD_ML_",
  "GOOGLE_",
  "VERTEX_",
];
const decodeRoutingSettings = Schema.decodeUnknownEffect(
  fromLenientJson(
    Schema.Struct({
      availableModels: Schema.optional(Schema.Array(Schema.String)),
      availableModelsMatch: Schema.optional(Schema.Literals(["prefix", "exact"])),
      env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      model: Schema.optional(Schema.String),
      modelOverrides: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    }),
  ),
);
type RoutingSettings = Effect.Success<ReturnType<typeof decodeRoutingSettings>>;

export type ResolveClaudeModelRoutes = (
  base: ClaudeModelCatalog,
  cwd: string | null,
  launchSettings?: RoutingSettings,
) => Effect.Effect<ClaudeModelCatalog>;

function routingSettingsPayload(settings: RoutingSettings): string {
  const sortedEntries = (entries: Readonly<Record<string, string | undefined>> = {}) =>
    Object.entries(entries).toSorted(([left], [right]) => left.localeCompare(right));
  return JSON.stringify([
    settings.model ?? null,
    settings.availableModels ?? null,
    settings.availableModelsMatch ?? null,
    sortedEntries(settings.modelOverrides),
    sortedEntries(settings.env).filter(([name]) =>
      ROUTING_ENV_PREFIXES.some((prefix) => name.startsWith(prefix)),
    ),
  ]);
}

const EMPTY_ROUTING_SETTINGS = routingSettingsPayload({});

export const resolveClaudeModelSettingsKey = Effect.fn("resolveClaudeModelSettingsKey")(
  function* (input: {
    readonly settingSources: ReadonlyArray<SettingSource>;
    readonly cwd: string | null;
    readonly customConfigDir?: string;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const localDirectory =
      input.cwd === null ? null : yield* claudeLocalSettingsDirectory(input.cwd);
    const readSettingsFile = (file: string) =>
      fs.readFileString(file).pipe(
        Effect.flatMap(decodeRoutingSettings),
        Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed({})),
      );
    if (localDirectory !== null && localDirectory !== input.cwd) {
      const rootLocal = yield* readSettingsFile(
        path.join(localDirectory, ".claude", "settings.local.json"),
      );
      if (routingSettingsPayload(rootLocal) !== EMPTY_ROUTING_SETTINGS) return undefined;
    }
    const { effective } = yield* Effect.tryPromise({
      try: () =>
        resolveSettings({
          ...(input.cwd === null ? {} : { cwd: input.cwd }),
          settingSources: [...input.settingSources],
        }),
      catch: () => "Claude settings unavailable",
    });
    const configDir = input.customConfigDir;
    const customSettings =
      configDir === undefined
        ? []
        : yield* Effect.forEach(["settings.json", "remote-settings.json"], (file) =>
            readSettingsFile(path.join(configDir, file)).pipe(Effect.map(routingSettingsPayload)),
          );
    const scope = [routingSettingsPayload(effective), ...customSettings].join("\0");
    const digest = yield* Effect.tryPromise({
      try: () => crypto.subtle.digest("SHA-256", new TextEncoder().encode(scope)),
      catch: () => "Claude settings unavailable",
    });
    return Hex.encode(new Uint8Array(digest));
  },
  Effect.orElseSucceed(() => undefined),
);

type ReportedModel = Pick<ModelInfo, "value" | "resolvedModel">;

export const makeClaudeCodeModelRoutes = Effect.fn("makeClaudeCodeModelRoutes")(function* (
  settingsKey: (cwd: string | null) => Effect.Effect<string | undefined>,
) {
  const reported = yield* Ref.make<{
    readonly models: ReadonlyArray<ReportedModel>;
    readonly scope: string | undefined;
  }>({ models: [], scope: undefined });
  return {
    record: (models: ReadonlyArray<ReportedModel>, scope: string | undefined) =>
      Ref.set(reported, { models, scope }),
    route: Effect.fn("ClaudeCodeModelRoutes.route")(function* (
      base: ClaudeModelCatalog,
      cwd: string | null,
      launchSettings?: RoutingSettings,
    ) {
      const { models, scope } = yield* Ref.get(reported);
      if (
        scope === undefined ||
        routingSettingsPayload(launchSettings ?? {}) !== EMPTY_ROUTING_SETTINGS
      ) {
        return base;
      }
      const routed = withClaudeCodeModelRoutes(base, models);
      if (routed === base) return base;
      return (yield* settingsKey(cwd)) === scope ? routed : base;
    }),
  };
});
