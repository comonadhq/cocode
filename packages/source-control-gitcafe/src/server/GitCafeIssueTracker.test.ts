import * as FeatureFlags from "@cocode/shared/FeatureFlags";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as SourceControlRateLimit from "@cocode/source-control-core/server/SourceControlRateLimit";
import * as TestSourceControlHost from "@cocode/source-control-testing/TestSourceControlHost";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Digest from "effect/crypto/Digest";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { driver } from "./driver.ts";

const target = { cwd: "/repo", host: "git.cafe", scope: "owner/repo" };
const timestamp = "2026-12-01T10:00:00Z";
const actor = {
  kind: "local",
  actorId: "alice-id",
  handle: "alice",
  displayName: "Alice",
  avatarUrl: "/avatars/alice",
};
const bug = { id: "label-bug", name: "Bug", color: "#d73a4a" };
const docs = { id: "label-docs", name: "Docs", color: null };
const issue = {
  number: 7,
  title: "Fix export",
  description: "Export omits the first row.",
  stateType: "canceled",
  author: actor,
  createdAt: timestamp,
  updatedAt: timestamp,
  closedAt: timestamp,
  labels: [bug, docs],
  assignees: [{ actor }],
};

function fixture(routes: Readonly<Record<string, Response>>) {
  return driver.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        TestSourceControlHost.layer(),
        FileSystem.layerNoop({}),
        Digest.layerWebCrypto,
        FeatureFlags.layerTest(),
        SourceControlRateLimit.layer,
        Layer.succeed(HostProcess.Environment, { CAFE_TOKEN: "fixture-token" }),
        Layer.succeed(HostProcess.WorkingDirectory, "/server"),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            const url = new URL(request.url);
            expect(url.origin).toBe("https://git.cafe");
            expect(request.method).toBe("GET");
            const route = routes[url.pathname + url.search];
            if (route === undefined) {
              return Effect.die(
                new Error(`Unexpected GitCafe request ${url.pathname}${url.search}`),
              );
            }
            return Effect.succeed(HttpClientResponse.fromWeb(request, route));
          }),
        ),
      ),
    ),
    Effect.flatMap(({ issues }) =>
      issues === undefined
        ? Effect.die(new Error("GitCafe driver has no issue tracker."))
        : Effect.succeed(issues),
    ),
  );
}

it.effect(
  "[control:int-gitcafe-issue-list] browses assigned issues with all selected labels and keeps the next page",
  () =>
    Effect.gen(function* () {
      const tracker = yield* fixture({
        "/api/auth/principal": Response.json({ actorId: "alice-id", handle: "alice" }),
        "/api/repos/owner/repo/labels?limit=100": Response.json({ items: [bug, docs], next: null }),
        "/api/repos/owner/repo/issues/?limit=10&sort=updated&direction=desc&statuses=closed&q=export&assignee=alice-id&labels=label-bug&after=first":
          Response.json({
            items: [issue, { ...issue, number: 8, labels: [bug] }],
            next: "second",
          }),
      });

      const page = yield* tracker.listIssues({
        ...target,
        involvement: "assigned",
        viewer: "alice",
        state: "closed",
        limit: 10,
        query: "export",
        labels: ["bug", "Docs"],
        sort: "updated",
        cursor: "first",
      });

      expect(page).toEqual({
        items: [
          {
            key: "7",
            displayKey: "#7",
            title: "Fix export",
            url: "https://git.cafe/owner/repo/issues/7",
            author: { login: "alice", name: "Alice", avatarUrl: "https://git.cafe/avatars/alice" },
            state: { category: "closed", name: "Canceled", closeReason: "canceled" },
            createdAt: timestamp,
            updatedAt: timestamp,
            closedAt: timestamp,
            assignees: [
              { login: "alice", name: "Alice", avatarUrl: "https://git.cafe/avatars/alice" },
            ],
            labels: [
              { name: "Bug", color: "#d73a4a" },
              { name: "Docs", color: null },
            ],
            commentCount: 0,
          },
        ],
        nextCursor: "second",
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "[control:int-gitcafe-issue-comments] opens a read-only issue when GitCafe denies access to its comments",
  () =>
    Effect.gen(function* () {
      const tracker = yield* fixture({
        "/api/repos/owner/repo/issues/7": Response.json(issue),
        "/api/repos/owner/repo/issues/7/comments/?limit=100": new Response(null, { status: 403 }),
      });

      expect(tracker.capabilities).toEqual({
        create: false,
        edit: false,
        comment: false,
        labels: false,
        assignees: false,
        reactions: false,
        templates: false,
        linkedPullRequests: false,
        events: false,
        search: true,
      });
      const detail = yield* tracker.getIssue({ ...target, key: "7" });
      expect(detail).toMatchObject({
        body: "Export omits the first row.",
        commentCount: 0,
        comments: [],
        commentsCursor: null,
        commentsUnavailable: true,
        viewerPermissions: {
          setState: false,
          comment: false,
          edit: false,
          labels: false,
          assignees: false,
        },
      });
    }).pipe(Effect.scoped),
);

it.effect("reads every page when GitCafe supplies a comment cursor", () =>
  Effect.gen(function* () {
    const tracker = yield* fixture({
      "/api/repos/owner/repo/issues/7": Response.json(issue),
      "/api/repos/owner/repo/issues/7/comments/?limit=100": Response.json({
        items: [{ id: "first", author: actor, body: "I reproduced it.", createdAt: timestamp }],
        next: "second",
      }),
      "/api/repos/owner/repo/issues/7/comments/?limit=100&after=second": Response.json({
        items: [
          { id: "second", author: actor, body: "The export now works.", createdAt: timestamp },
        ],
        next: null,
      }),
    });

    const detail = yield* tracker.getIssue({ ...target, key: "7" });
    expect(detail.comments.map(({ id, body }) => [id, body])).toEqual([
      ["first", "I reproduced it."],
      ["second", "The export now works."],
    ]);
    expect(detail.commentCount).toBe(2);
    expect(detail.commentsCursor).toBeNull();
    expect(detail.commentsUnavailable).toBeUndefined();
  }).pipe(Effect.scoped),
);
