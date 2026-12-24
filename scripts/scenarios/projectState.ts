import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@cocode/contracts/auth";
import { CommandId, ProjectId } from "@cocode/contracts/baseSchemas";
import { EnvironmentHttpApi } from "@cocode/contracts/environmentHttp";
import type { ProjectMutation } from "@cocode/contracts/project";
import { isLocalLoopbackHost } from "@cocode/shared/hostClassification";
import { readLiveServerRuntimeState } from "@cocode/shared/serverRuntimeState";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import { ScenarioError } from "./shell.ts";

type ScenarioCli<R> = (
  args: ReadonlyArray<string>,
) => Effect.Effect<{ readonly stdout: string }, ScenarioError, R>;

type ServerConnection = {
  readonly key: string;
  readonly api: {
    readonly client: HttpApiClient.ForApi<typeof EnvironmentHttpApi>;
    readonly headers: { readonly authorization: string };
  } | null;
};

type AddedProject =
  | { readonly via: "api"; readonly id: ProjectId }
  | { readonly via: "cli"; readonly workspace: string };

const uuid = SecureRandom.SecureRandom.pipe(
  Effect.flatMap((random) => random.uuidV4()),
  Effect.provide(NodeCrypto.layer),
);
const decodeOrigin = Schema.decodeUnknownEffect(Schema.URLFromString);

export function makeScenarioProjects<R>(home: string, cli: ScenarioCli<R>) {
  const projects: AddedProject[] = [];
  const connectionLock = Semaphore.makeUnsafe(1);
  let connection: ServerConnection | undefined;

  const connect = Effect.fn("scenario.connectProjectApi")(function* (key: string, origin: string) {
    if (connection?.key === key) return connection;
    const { stdout } = yield* cli([
      "auth",
      "session",
      "issue",
      "--token-only",
      "--label",
      "scenario",
      "--scope",
      AuthOrchestrationReadScope,
      "--scope",
      AuthOrchestrationOperateScope,
      "--ttl",
      "1h",
    ]);
    const token = stdout.trim();
    if (token.length === 0) {
      return yield* new ScenarioError({ message: "Could not issue the scenario project session." });
    }
    const client = yield* HttpApiClient.make(EnvironmentHttpApi, { baseUrl: origin }).pipe(
      Effect.provide(FetchHttpClient.layer),
    );
    connection = { key, api: { client, headers: { authorization: `Bearer ${token}` } } };
    return connection;
  }, connectionLock.withPermits(1));

  const connected = Effect.gen(function* () {
    const path = yield* Path.Path;
    const runtime = yield* readLiveServerRuntimeState(
      path.join(home, "userdata", "server-runtime.json"),
    );
    if (Option.isNone(runtime)) return undefined;
    const origin = yield* decodeOrigin(runtime.value.origin).pipe(Effect.option);
    if (
      Option.isNone(origin) ||
      origin.value.protocol !== "http:" ||
      !isLocalLoopbackHost(origin.value.hostname)
    ) {
      return undefined;
    }
    const { pid, startedAt } = runtime.value;
    return yield* connect(`${pid}\n${origin.value.origin}\n${startedAt}`, origin.value.origin);
  });

  const mutate = Effect.fn("scenario.mutateProject")(function* (payload: ProjectMutation) {
    const current = yield* connected;
    if (current === undefined || current.api === null) return Option.none();
    return yield* current.api.client.projects
      .mutate({ headers: current.api.headers, payload })
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.asSome,
        Effect.catchIf(
          (cause) =>
            HttpClientError.isHttpClientError(cause) &&
            (cause.response?.status === 404 || cause.response?.status === 405),
          () =>
            Effect.sync(() => {
              if (connection === current) connection = { key: current.key, api: null };
              return Option.none();
            }),
        ),
        Effect.mapError((cause) => {
          const status = HttpClientError.isHttpClientError(cause)
            ? cause.response?.status
            : undefined;
          return new ScenarioError({ message: `${payload.type}: ${status ?? cause._tag}` });
        }),
      );
  });

  const add = Effect.fn("scenario.addProject")(function* (workspace: string, title: string) {
    const created = yield* mutate({
      type: "project.create",
      commandId: CommandId.make(yield* uuid),
      projectId: ProjectId.make(yield* uuid),
      workspaceRoot: workspace,
      title,
    });
    if (Option.isSome(created)) {
      projects.push({ via: "api", id: created.value.id });
      return;
    }
    yield* cli(["project", "add", workspace, "--title", title]);
    projects.push({ via: "cli", workspace });
  });

  const remove = Effect.fn("scenario.removeProject")(function* (project: AddedProject) {
    if (project.via === "api") {
      const deleted = yield* mutate({
        type: "project.delete",
        commandId: CommandId.make(yield* uuid),
        projectId: project.id,
        force: true,
      });
      if (Option.isSome(deleted)) return;
    }
    const identifier = project.via === "api" ? project.id : project.workspace;
    yield* cli(["project", "remove", identifier, "--force"]);
  });

  /** The app can create a project too, and the next scenario must not see it. */
  const removeUntracked = Effect.gen(function* () {
    const current = yield* connected;
    if (current === undefined || current.api === null) return;
    const { client, headers } = current.api;
    const left = yield* client.projects.snapshot({ headers }).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.mapError((cause) => new ScenarioError({ message: `project list: ${cause._tag}` })),
    );
    for (const { id, deletedAt } of left.projects) {
      if (deletedAt === null) yield* remove({ via: "api", id });
    }
  });

  return {
    add,
    track: (id: ProjectId) => {
      projects.push({ via: "api", id });
    },
    cleanup: Effect.suspend(() => Effect.forEach(projects, remove, { discard: true })).pipe(
      Effect.andThen(removeUntracked),
    ),
  };
}
