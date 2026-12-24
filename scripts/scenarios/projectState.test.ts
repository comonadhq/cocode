import { ProjectId } from "@cocode/contracts/baseSchemas";
import { ProjectMutation, type Project } from "@cocode/contracts/project";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { makeScenarioProjects } from "./projectState.ts";

const origin = "http://127.0.0.1:27350";
const startedAt = "2026-11-18T01:00:00.000Z";
const decode = Schema.decodeUnknownSync(ProjectMutation);
const makeFixture = Effect.fn("test.makeScenarioProjectFixture")(function* (status = 200) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-project-fixture-" });
  const userdata = path.join(home, "userdata");
  yield* fs.makeDirectory(userdata);
  const writeRuntime = (time: string, serverOrigin = origin) =>
    fs.writeFileString(
      path.join(userdata, "server-runtime.json"),
      JSON.stringify({
        version: 1,
        pid: process.pid,
        origin: serverOrigin,
        port: 27_350,
        startedAt: time,
      }),
    );
  const commands: Array<ReadonlyArray<string>> = [];
  const requests: ProjectMutation[] = [];
  const active = new Map<string, Project>();
  let attempts = 0;
  const fixture = makeScenarioProjects(home, (args) =>
    Effect.sync(() => {
      commands.push(args);
      return { stdout: "fixture-token\n" };
    }),
  );
  const fetch: typeof globalThis.fetch = async (resource, options) => {
    const request = new Request(resource, options);
    expect(request.headers.get("authorization")).toBe("Bearer fixture-token");
    expect(request.redirect).toBe("error");
    if (request.url === `${origin}/api/projects` && status === 200) {
      return Response.json({ projects: [...active.values()], updatedAt: startedAt });
    }
    expect(request.url).toBe(`${origin}/api/projects/mutate`);
    expect(request.method).toBe("POST");
    attempts += 1;
    if (status !== 200) return new Response(null, { status });
    const mutation = decode(await request.json());
    requests.push(mutation);
    if (mutation.type === "project.create") {
      const project: Project = {
        id: mutation.projectId,
        title: mutation.title,
        workspaceRoot: mutation.workspaceRoot,
        scripts: [],
        defaultModelSelection: null,
        createdAt: startedAt,
        updatedAt: startedAt,
        deletedAt: null,
      };
      active.set(project.id, project);
      return Response.json(project);
    }
    const previous = active.get(mutation.projectId);
    if (mutation.type !== "project.delete" || previous === undefined || !mutation.force) {
      return new Response(null, { status: 400 });
    }
    active.delete(previous.id);
    return Response.json({ ...previous, deletedAt: startedAt });
  };
  return { fixture, active, commands, requests, fetch, writeRuntime, attempts: () => attempts };
});

it.effect(
  "[control:scenario-mutation-session] uses one scoped session and cleans up by project ID",
  () =>
    Effect.gen(function* () {
      const { fixture, commands, requests, fetch, writeRuntime } = yield* makeFixture();
      yield* writeRuntime(startedAt);
      yield* Effect.gen(function* () {
        yield* fixture.add("/fixture/first", "First");
        yield* fixture.add("/fixture/second", "Second");
        expect(commands).toHaveLength(1);
        yield* writeRuntime("2026-11-18T02:00:00.000Z");
        yield* fixture.cleanup;
      }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
      const issueSession = [
        "auth",
        "session",
        "issue",
        "--token-only",
        "--label",
        "scenario",
        "--scope",
        "orchestration:read",
        "--scope",
        "orchestration:operate",
        "--ttl",
        "1h",
      ];
      expect(commands).toEqual([issueSession, issueSession]);
      expect(requests.map((request) => request.type)).toEqual([
        "project.create",
        "project.create",
        "project.delete",
        "project.delete",
      ]);
      expect(requests.slice(2).map((request) => request.projectId)).toEqual(
        requests.slice(0, 2).map((request) => request.projectId),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("removes a project that the app created itself", () =>
  Effect.gen(function* () {
    const { fixture, active, fetch, writeRuntime } = yield* makeFixture();
    yield* writeRuntime(startedAt);
    const id = ProjectId.make("made-by-the-app");
    active.set(id, {
      id,
      title: "Made by the app",
      workspaceRoot: "/fixture/app",
      scripts: [],
      defaultModelSelection: null,
      createdAt: startedAt,
      updatedAt: startedAt,
      deletedAt: null,
    });
    yield* fixture.cleanup.pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
    expect([...active.keys()]).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("uses the CLI for an older server and remembers its missing mutation route", () =>
  Effect.gen(function* () {
    const { fixture, commands, fetch, writeRuntime, attempts } = yield* makeFixture(404);
    yield* writeRuntime(startedAt);
    yield* Effect.gen(function* () {
      yield* fixture.add("/fixture/first", "First");
      yield* fixture.add("/fixture/second", "Second");
      yield* fixture.cleanup;
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
    expect(attempts()).toBe(1);
    expect(commands.slice(1)).toEqual([
      ["project", "add", "/fixture/first", "--title", "First"],
      ["project", "add", "/fixture/second", "--title", "Second"],
      ["project", "remove", "/fixture/first", "--force"],
      ["project", "remove", "/fixture/second", "--force"],
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps a refused mutation as a failure without a CLI write", () =>
  Effect.gen(function* () {
    const { fixture, commands, fetch, writeRuntime, attempts } = yield* makeFixture(403);
    yield* writeRuntime(startedAt);
    const error = yield* fixture
      .add("/fixture/first", "First")
      .pipe(Effect.flip, Effect.provideService(FetchHttpClient.Fetch, fetch));
    expect(error.message).toContain("project.create");
    expect(attempts()).toBe(1);
    expect(commands).toHaveLength(1);
    expect(commands[0]?.slice(0, 3)).toEqual(["auth", "session", "issue"]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each(["absent", "remote"] as const)(
  "uses the CLI when the runtime location is %s",
  (location) =>
    Effect.gen(function* () {
      const { fixture, commands, writeRuntime, fetch, attempts } = yield* makeFixture();
      if (location === "remote") yield* writeRuntime(startedAt, "https://example.invalid");
      yield* Effect.gen(function* () {
        yield* fixture.add("/fixture/first", "First");
        yield* fixture.cleanup;
      }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
      expect(attempts()).toBe(0);
      expect(commands).toEqual([
        ["project", "add", "/fixture/first", "--title", "First"],
        ["project", "remove", "/fixture/first", "--force"],
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
