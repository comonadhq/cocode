import { assert, it } from "@effect/vitest";
import { ProjectId } from "@cocode/contracts/baseSchemas";
import { IssueTrackerKind } from "@cocode/contracts/issue";
import * as NodeSqliteClient from "@cocode/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as IssueTrackerBindings from "./IssueTrackerBindings.ts";
import { runMigrations } from "./Migrations.ts";

const testLayer = IssueTrackerBindings.layer.pipe(
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
);

it.effect(
  "[control:int-issue-binding-upgrade] upgrades an existing database and replaces a project’s tracker binding",
  () =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: 94 });
      yield* runMigrations();
      const bindings = yield* IssueTrackerBindings.IssueTrackerBindingsRepository;
      const projectId = ProjectId.make("project");
      const tracker = IssueTrackerKind.make("linear");
      const updatedAt = "2026-11-17T00:00:00.000Z";
      yield* bindings.set({ projectId, binding: { tracker, scope: "TEAM-A" }, updatedAt });
      const binding = { tracker, scope: "TEAM-B" };
      yield* bindings.set({ projectId, binding, updatedAt });
      assert.deepStrictEqual(yield* bindings.list(), new Map([[projectId, binding]]));
    }).pipe(Effect.provide(testLayer)),
);
