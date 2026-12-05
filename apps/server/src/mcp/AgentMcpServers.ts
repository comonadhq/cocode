import {
  AgentMcpImportError,
  AgentMcpSource,
  McpServerConfig,
  McpServerName,
  McpServerVariable,
  type AgentMcpCandidate,
  type AgentMcpImport,
  type ServerSettingsError,
} from "@cocode/contracts";
import { sha256Hex } from "@cocode/shared/auth";
import * as HostProcess from "@cocode/shared/HostProcess";
import { fromLenientJson } from "@cocode/shared/schemaJson";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { parse as parseToml } from "smol-toml";

import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";

export class AgentMcpServers extends Context.Service<
  AgentMcpServers,
  {
    readonly preview: Effect.Effect<{ readonly candidates: ReadonlyArray<AgentMcpCandidate> }>;
    readonly importServer: (
      input: AgentMcpImport,
    ) => Effect.Effect<void, AgentMcpImportError | ServerSettingsError>;
  }
>()("cocode/mcp/AgentMcpServers") {}

const decodeConfig = Schema.decodeUnknownOption(McpServerConfig);
const decodeName = Schema.decodeUnknownOption(McpServerName);
const decodeVariable = Schema.decodeUnknownOption(McpServerVariable);
const stringRecord = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.String));
const ConfigRecord = Schema.Record(Schema.String, Schema.Unknown);
const rawRecord = Schema.decodeUnknownOption(ConfigRecord);
const decodeClaudeConfig = Schema.decodeUnknownOption(fromLenientJson(ConfigRecord));
const encodeRevisionInputs = Schema.encodeSync(
  Schema.fromJsonString(Schema.Tuple([AgentMcpSource, McpServerName, McpServerConfig, Schema.Int])),
);
const references = /^(?:(?:Bearer|Basic|Token) )?\$\{(?:env:)?[A-Za-z_][A-Za-z0-9_]*\}$/;
const variableName = /^[A-Za-z_][A-Za-z0-9_]*$/;
const maxConfigBytes = 1024 * 1024;

function urlFrom(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") &&
      url.username === "" &&
      url.password === ""
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

function transportFrom(source: AgentMcpSource, entry: Readonly<Record<string, unknown>>) {
  if (entry.type === "sse") return undefined;
  const stdio = typeof entry.command === "string";
  const rawVariables = stdio ? entry.env : source === "claude" ? entry.headers : entry.http_headers;
  const declared = Option.getOrElse(rawRecord(rawVariables), () => ({}));
  const variables = new Map<string, McpServerVariable>();
  let omittedValues = 0;
  const add = (name: string, value: string) => {
    const key = stdio ? name : name.toLowerCase();
    if (variables.has(key)) return;
    const variable = decodeVariable({ name, value, sensitive: false });
    if (Option.isSome(variable)) variables.set(key, variable.value);
  };
  for (const [name, value] of Object.entries(declared)) {
    if (typeof value === "string" && references.test(value)) add(name, value);
    else omittedValues += 1;
  }
  if (source === "codex") {
    if (stdio && Array.isArray(entry.env_vars)) {
      for (const name of entry.env_vars) {
        if (typeof name === "string" && variableName.test(name)) {
          add(name, "${" + name + ":-}");
        }
      }
    } else if (!stdio) {
      const bearer = entry.bearer_token_env_var;
      if (typeof bearer === "string" && variableName.test(bearer)) {
        add("Authorization", "Bearer ${" + bearer + "}");
      }
      const headers = Option.getOrElse(stringRecord(entry.env_http_headers), () => ({}));
      for (const [header, name] of Object.entries(headers)) {
        if (variableName.test(name)) add(header, "${" + name + ":-}");
      }
    }
  }
  const entries = Array.from(variables.values());
  return {
    omittedValues,
    config: decodeConfig({
      enabled: entry.enabled !== false && entry.disabled !== true && omittedValues === 0,
      transport: stdio
        ? { type: "stdio", command: entry.command, args: entry.args ?? [], env: entries }
        : { type: "http", url: urlFrom(entry.url), headers: entries },
    }),
  };
}

const readConfigs = Effect.fn("AgentMcpServers.readConfigs")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const configs = [
    { source: "claude", file: path.join(env.CLAUDE_CONFIG_DIR?.trim() || home, ".claude.json") },
    {
      source: "codex",
      file: path.join(env.CODEX_HOME?.trim() || path.join(home, ".codex"), "config.toml"),
    },
  ] as const;
  return yield* Effect.forEach(configs, ({ source, file }) =>
    Effect.gen(function* () {
      const info = yield* fs.stat(file);
      if (info.type !== "File" || info.size > BigInt(maxConfigBytes)) return [];
      const handle = yield* fs.open(file);
      const bytes = yield* handle.readAlloc(maxConfigBytes + 1);
      if (Option.isNone(bytes) || bytes.value.length > maxConfigBytes) return [];
      const text = new TextDecoder().decode(bytes.value);
      const root =
        source === "claude"
          ? decodeClaudeConfig(text)
          : yield* Effect.try({ try: () => rawRecord(parseToml(text)), catch: () => null }).pipe(
              Effect.orElseSucceed(() => Option.none()),
            );
      if (Option.isNone(root)) return [];
      const entries = rawRecord(root.value[source === "claude" ? "mcpServers" : "mcp_servers"]);
      if (Option.isNone(entries)) return [];
      return yield* Effect.forEach(Object.entries(entries.value), ([key, raw]) =>
        Effect.gen(function* () {
          const name = decodeName(key);
          const entry = rawRecord(raw);
          if (Option.isNone(name) || Option.isNone(entry)) return [];
          const found = transportFrom(source, entry.value);
          if (found === undefined || Option.isNone(found.config)) return [];
          const config = found.config.value;
          const revision = yield* Effect.promise(() =>
            sha256Hex(encodeRevisionInputs([source, name.value, config, found.omittedValues])),
          );
          return [
            {
              candidate: {
                source,
                name: name.value,
                revision,
                transport: config.transport.type,
                enabled: config.enabled,
                omittedValues: found.omittedValues,
              } satisfies AgentMcpCandidate,
              config,
            },
          ];
        }),
      ).pipe(Effect.map((candidates) => candidates.flat()));
    }).pipe(
      Effect.scoped,
      Effect.orElseSucceed(() => []),
    ),
  ).pipe(Effect.map((candidates) => candidates.flat()));
});

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* ProjectService.ProjectService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const read = readConfigs().pipe(
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
  );
  return AgentMcpServers.of({
    preview: read.pipe(
      Effect.map((rows) => ({
        candidates: rows.map(({ candidate }) => candidate),
      })),
    ),
    importServer: Effect.fn("AgentMcpServers.importServer")(function* (input) {
      const items = yield* read;
      const selected = items.find(
        ({ candidate }) =>
          candidate.source === input.source &&
          candidate.name === input.name &&
          candidate.revision === input.revision,
      );
      if (selected === undefined) {
        return yield* new AgentMcpImportError({ reason: "config-changed" });
      }
      if (input.projectId !== undefined) {
        const project = yield* projects
          .getById(input.projectId)
          .pipe(Effect.mapError(() => new AgentMcpImportError({ reason: "project-unavailable" })));
        if (Option.isNone(project)) {
          return yield* new AgentMcpImportError({ reason: "project-unavailable" });
        }
      }
      yield* settings.importMcpServer({
        name: selected.candidate.name,
        config: selected.config,
        ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      });
    }),
  });
});

export const layer = Layer.effect(AgentMcpServers, make);
