import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestSourceControlHost from "@cocode/source-control-testing/TestSourceControlHost";

import * as ForgejoCli from "./ForgejoCli.ts";
import * as ForgejoPullRequestProvider from "./ForgejoPullRequestProvider.ts";

it.effect("filters listed pull requests by the requested state", () =>
  Effect.gen(function* () {
    // Forgejo answers a `state=closed` query with merged and closed-unmerged rows alike.
    const rows = [true, false].map((merged) => ({
      number: merged ? 1 : 2,
      title: `Pull request ${merged ? 1 : 2}`,
      body: "",
      html_url: `https://forge.example:3000/maria/project/pulls/${merged ? 1 : 2}`,
      user: { login: "maria" },
      state: "closed",
      merged,
      head: { ref: "feature", sha: "head-sha", repo: null },
      base: { ref: "main", sha: "base-sha", repo: null },
      created_at: "2026-10-12T00:00:00Z",
      updated_at: "2026-10-12T00:00:00Z",
      closed_at: "2026-10-13T00:00:00Z",
      merged_at: merged ? "2026-10-13T00:00:00Z" : null,
      labels: [],
    }));
    const provider = yield* ForgejoPullRequestProvider.make.pipe(
      Effect.provide(
        Layer.mock(ForgejoCli.ForgejoCli)({
          api: (input) => {
            const [path, query] = input.path.split("?");
            assert.strictEqual(path, "repos/maria/project/pulls");
            const params = new URLSearchParams(query);
            // A merged list asks Forgejo for closed rows and separates them itself.
            const state = params.get("state");
            assert.ok(state === "closed" || state === "open" || state === "all");
            const page = params.get("page") === "1" && state !== "open" ? rows : [];
            return Effect.succeed(TestSourceControlHost.processOutput(JSON.stringify(page)));
          },
        }),
      ),
    );
    const input = {
      cwd: "/forgejo",
      repository: "maria/project",
      host: "forge.example:3000",
      involvement: "all" as const,
      viewer: "maria",
      limit: 10,
    };
    const numbers = (state: "open" | "closed" | "merged" | "all") =>
      provider
        .listChangeRequests({ ...input, state })
        .pipe(Effect.map((page) => page.items.map((item) => item.number)));

    assert.deepStrictEqual(yield* numbers("merged"), [1]);
    assert.deepStrictEqual(yield* numbers("closed"), [2]);
    assert.deepStrictEqual(yield* numbers("all"), [1, 2]);
    assert.deepStrictEqual(yield* numbers("open"), []);
  }),
);

const fastForwardOnly = {
  cwd: "/forgejo",
  repository: "maria/project",
  host: "forge.example:3000",
  number: 3,
};
const fastForwardOnlySettings = {
  allow_merge_commits: false,
  allow_squash_merge: false,
  allow_rebase: false,
  allow_rebase_explicit: false,
  allow_fast_forward_only_merge: true,
  default_merge_style: "fast-forward-only",
};
const fastForwardOnlyProvider = (
  writes: Array<{ path: string; body: unknown; method?: string }>,
  mergeSettings: object = fastForwardOnlySettings,
  timeline: ReadonlyArray<{ type: string }> = [],
) =>
  ForgejoPullRequestProvider.make.pipe(
    Effect.provide(
      Layer.mock(ForgejoCli.ForgejoCli)({
        api: (input) => {
          const [path, query] = input.path.split("?");
          const reply = (value: unknown) =>
            Effect.succeed(TestSourceControlHost.processOutput(JSON.stringify(value)));
          if (input.method === "POST") {
            writes.push({ path: input.path, body: input.body });
            return reply("");
          }
          if (input.method === "DELETE") {
            writes.push({ path: input.path, body: input.body, method: "DELETE" });
            return reply("");
          }
          switch (path) {
            case "user":
              return reply({ login: "maria" });
            case "repos/maria/project":
              return reply({
                full_name: "maria/project",
                permissions: { push: true, admin: true },
                ...mergeSettings,
              });
            case "repos/maria/project/pulls/3":
              return reply({
                number: 3,
                title: "Fast-forward me",
                body: "",
                html_url: "https://forge.example:3000/maria/project/pulls/3",
                user: { login: "maria" },
                state: "open",
                merged: false,
                mergeable: true,
                head: { ref: "feature", sha: "head-sha", repo: null },
                base: { ref: "main", sha: "base-sha", repo: null },
                merge_base: "base-sha",
                created_at: "2026-10-12T00:00:00Z",
                updated_at: "2026-10-12T00:00:00Z",
                closed_at: null,
                merged_at: null,
                labels: [],
              });
            case "repos/maria/project/branches/main":
              return reply({});
            case "repos/maria/project/issues/3/timeline":
              // Without a `link` header the provider pages until one comes back empty.
              return reply(new URLSearchParams(query).get("page") === "1" ? timeline : []);
            default:
              return reply([]);
          }
        },
      }),
    ),
  );

it.effect("offers a fast-forward merge on a repository that only allows fast-forward", () =>
  Effect.gen(function* () {
    const provider = yield* fastForwardOnlyProvider([]);
    const detail = yield* provider.getChangeRequest(fastForwardOnly);
    const allowed = provider.capabilities.mergeMethods.filter(
      (method) => detail.mergeCapabilities[method],
    );
    assert.deepStrictEqual(allowed, ["fast-forward"]);
  }),
);

it.effect("schedules a squash merge for when checks succeed", () =>
  Effect.gen(function* () {
    const writes: Array<{ path: string; body: unknown }> = [];
    const provider = yield* fastForwardOnlyProvider(writes, {});
    yield* provider.runAction({
      ...fastForwardOnly,
      action: "enable-auto-merge",
      mergeMethod: "squash",
    });
    assert.deepStrictEqual(writes, [
      {
        path: "repos/maria/project/pulls/3/merge",
        body: { Do: "squash", delete_branch_after_merge: false, merge_when_checks_succeed: true },
      },
    ]);
  }),
);

it.effect("reads auto-merge state from the latest timeline schedule event", () =>
  Effect.gen(function* () {
    const autoMerge = (timeline: ReadonlyArray<{ type: string }>) =>
      fastForwardOnlyProvider([], {}, timeline).pipe(
        Effect.flatMap((provider) => provider.getChangeRequest(fastForwardOnly)),
        Effect.map((detail) => detail.autoMergeEnabled),
      );
    assert.strictEqual(yield* autoMerge([]), false);
    assert.strictEqual(
      yield* autoMerge([{ type: "comment" }, { type: "pull_scheduled_merge" }, { type: "label" }]),
      true,
    );
    assert.strictEqual(
      yield* autoMerge([{ type: "pull_scheduled_merge" }, { type: "pull_cancel_scheduled_merge" }]),
      false,
    );
  }),
);

// An empty `link` header marks the last page.
const labelPage = (value: unknown) =>
  Effect.succeed({
    ...TestSourceControlHost.processOutput(JSON.stringify(value)),
    stderr: "link: \n",
  });

it.effect("lists organization labels after repository labels, tolerating a personal owner", () =>
  Effect.gen(function* () {
    const make = (
      orgLabels: ReturnType<typeof labelPage> | Effect.Effect<never, ForgejoCli.ForgejoCliError>,
    ) =>
      ForgejoPullRequestProvider.make.pipe(
        Effect.provide(
          Layer.mock(ForgejoCli.ForgejoCli)({
            api: (input) => {
              const [route] = input.path.split("?");
              if (route === "repos/forgejo/acme/web/labels") {
                return labelPage([{ id: 3, name: "bug", color: "d73a4a" }]);
              }
              if (route === "orgs/acme/labels") return orgLabels;
              return Effect.die(`unexpected route ${route}`);
            },
          }),
        ),
      );
    const input = { cwd: "/forgejo", repository: "forgejo/acme/web", host: "forge.example:3000" };

    const org = yield* make(
      labelPage([
        { id: 99, name: "bug", color: "000000" },
        { id: 101, name: "security", color: "ff0000" },
      ]),
    );
    assert.deepStrictEqual(yield* org.listRepositoryLabels!(input), {
      items: [
        { name: "bug", color: "d73a4a" },
        { name: "security", color: "ff0000" },
      ],
      truncated: false,
    });

    const personal = yield* make(
      Effect.fail(
        new ForgejoCli.ForgejoCliError({
          command: "fj",
          cwd: "/forgejo",
          detail: "404",
          reason: "not-found",
          httpStatus: 404,
        }),
      ),
    );
    assert.deepStrictEqual(yield* personal.listRepositoryLabels!(input), {
      items: [{ name: "bug", color: "d73a4a" }],
      truncated: false,
    });
  }),
);
