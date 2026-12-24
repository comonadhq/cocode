import { assert, describe, it } from "@effect/vitest";
import { MessageId, RunId, ThreadId } from "@cocode/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@cocode/contracts/orchestrationV2";
import type {
  ThreadAttachmentEntry,
  ThreadAttachmentsListResult,
} from "@cocode/contracts/threadAttachments";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";

import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  addThreadAttachmentsToDraft,
  loadedThreadAttachments,
  readThreadAttachmentPages,
  type ThreadAttachmentPages,
  threadAttachmentRemovals,
  threadTreeActivity,
} from "./threadAttachments.ts";

const root = ThreadId.make("root");

const entry = (name: string, threadId: ThreadId = root): ThreadAttachmentEntry => ({
  key: `attachment:${name}`,
  kind: "image",
  maker: "user",
  name: `${name}.png`,
  mimeType: "image/png",
  sizeBytes: 1,
  asset: { _tag: "attachment", attachmentId: name },
  threadId,
  runId: null,
  record: { _tag: "message", messageId: MessageId.make(`message:${name}`) },
  createdAt: DateTime.makeUnsafe("2026-12-24T00:00:00.000Z"),
  reverted: false,
});

describe("threadTreeActivity", () => {
  const shell = (
    id: string,
    parent: string | null,
    fields: Partial<OrchestrationV2ThreadShell> = {},
  ): OrchestrationV2ThreadShell => ({
    ...v2ThreadShell,
    id: ThreadId.make(id),
    lineage: {
      rootThreadId: root,
      parentThreadId: parent === null ? null : ThreadId.make(parent),
      relationshipToParent: parent === null ? null : "subagent",
    },
    ...fields,
  });

  it("follows nested threads and forks, and the runs of each thread that the list named", () => {
    const launched = shell("launched", null, { activeRunId: RunId.make("run:launched") });
    const shells = [
      shell("root", null),
      shell("child", "root"),
      shell("grandchild", "child", { latestRunId: RunId.make("run:1") }),
      shell("fork", null, {
        forkedFrom: { type: "run", threadId: root, runId: RunId.make("run:root") },
      }),
      launched,
      shell("loop-a", "loop-b"),
      shell("loop-b", "loop-a"),
    ];
    assert.deepEqual(threadTreeActivity(shells, root, []), {
      running: false,
      signature: "root:idle:null,child:idle:null,grandchild:idle:run:1,fork:idle:null",
    });
    assert.isTrue(threadTreeActivity(shells, root, [launched.id]).running);
    assert.equal(
      threadTreeActivity(shells, ThreadId.make("loop-a"), []).signature,
      "loop-a:idle:null,loop-b:idle:null",
    );
  });
});

describe("readThreadAttachmentPages", () => {
  const listOf = (stored: ReadonlyArray<ThreadAttachmentEntry>) => {
    const cursors: Array<string | undefined> = [];
    const readPage = (cursor?: string) => {
      cursors.push(cursor);
      const start = cursor === undefined ? 0 : stored.findIndex(({ key }) => key === cursor) + 1;
      const entries = stored.slice(start, start + 2);
      const last = entries.at(-1);
      return Effect.succeed({
        entries,
        nextCursor: last === undefined || start + 2 >= stored.length ? null : last.key,
        total: stored.length,
        threads: [],
        remoteTasks: [],
      } satisfies ThreadAttachmentsListResult);
    };
    return { cursors, readPage };
  };
  const namesOf = (pages: ThreadAttachmentPages) =>
    loadedThreadAttachments(pages).entries.map(({ name }) => name);

  it.effect("asks for one page when nothing changed, and for each page when something did", () =>
    Effect.gen(function* () {
      const [a, b, c, d, e] = ["a", "b", "c", "d", "e"].map((name) => entry(name));
      if (!a || !b || !c || !d || !e) return assert.fail("Expected five entries");
      const before = listOf([b, c, d, e]);
      const opened = yield* readThreadAttachmentPages({
        readPage: before.readPage,
        pageCount: 1,
        previous: Option.none(),
      });
      const both = yield* readThreadAttachmentPages({
        readPage: before.readPage,
        pageCount: 2,
        previous: Option.some(opened),
      });
      assert.deepEqual(namesOf(both), ["b.png", "c.png", "d.png", "e.png"]);
      assert.deepEqual(before.cursors, [undefined, undefined, c.key]);

      const same = listOf([b, c, d, e]);
      assert.deepEqual(
        yield* readThreadAttachmentPages({
          readPage: same.readPage,
          pageCount: 2,
          previous: Option.some(both),
        }),
        both,
      );
      assert.deepEqual(same.cursors, [undefined]);

      const after = listOf([a, b, c, d, e]);
      const grown = yield* readThreadAttachmentPages({
        readPage: after.readPage,
        pageCount: 2,
        previous: Option.some(both),
      });
      assert.deepEqual(namesOf(grown), ["a.png", "b.png", "c.png", "d.png"]);
      assert.equal(loadedThreadAttachments(grown).nextCursor, d.key);
      assert.deepEqual(after.cursors, [undefined, b.key]);
    }),
  );

  it.effect("reads the later pages again when page one only got a reverted run", () =>
    Effect.gen(function* () {
      const stored = ["a", "b", "c"].map((name) => entry(name));
      const previous = yield* readThreadAttachmentPages({
        readPage: listOf(stored).readPage,
        pageCount: 2,
        previous: Option.none(),
      });
      const reverted = listOf(stored.map((file) => ({ ...file, reverted: true })));
      const next = yield* readThreadAttachmentPages({
        readPage: reverted.readPage,
        pageCount: 2,
        previous: Option.some(previous),
      });
      assert.deepEqual(
        loadedThreadAttachments(next).entries.map((file) => file.reverted),
        [true, true, true],
      );
    }),
  );
});

describe("threadAttachmentRemovals", () => {
  it("gives one command for each thread and 100 files, without files on the user's disk", () => {
    const other = ThreadId.make("other");
    const many = Array.from({ length: 101 }, (_, index) => entry(`file-${index}`));
    const removals = threadAttachmentRemovals([
      ...many,
      entry("file-0"),
      entry("elsewhere", other),
      { threadId: other, key: "shown-image:hash:message" },
    ]);
    assert.deepEqual(
      removals.map(({ threadId, keys }) => [threadId, keys.length]),
      [
        [root, 100],
        [root, 1],
        [other, 1],
      ],
    );
    assert.deepEqual(threadAttachmentRemovals([]), []);
  });
});

describe("addThreadAttachmentsToDraft", () => {
  const file = { type: "file" as const, mimeType: "text/plain", sizeBytes: 1 };
  const makeDraft = (taken = 0) => {
    const files = Array.from({ length: taken }, () => file);
    let open = true;
    return {
      close: () => {
        open = false;
      },
      files,
      draft: {
        isOpen: () => open,
        files: () => files,
        attach: (next: typeof file) => files.push(next) > 0,
      },
    };
  };

  it.effect("[control:attachments-batch-draft] adds nothing after the draft changed", () =>
    Effect.gen(function* () {
      const { draft, files, close } = makeDraft();
      const loading = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const adding = yield* addThreadAttachmentsToDraft({
        items: ["first", "second"],
        draft,
        load: () =>
          Deferred.succeed(loading, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(file),
          ),
      }).pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(loading);
      close();
      yield* Deferred.succeed(release, undefined);
      assert.deepEqual(yield* Fiber.join(adding), {
        added: [],
        didNotFit: [],
        failed: ["first", "second"],
      });
      assert.lengthOf(files, 0);
    }),
  );

  it.effect("[control:attachments-batch-retry] tries again only what failed", () =>
    Effect.gen(function* () {
      const { draft, files } = makeDraft();
      const loads: string[] = [];
      const add = (items: ReadonlyArray<string>, broken: string | null) =>
        addThreadAttachmentsToDraft({
          items,
          draft,
          load: (item) => {
            loads.push(item);
            return item === broken ? Effect.fail("offline") : Effect.succeed(file);
          },
        });
      const first = yield* add(["first", "second", "third"], "second");
      assert.deepEqual(first, { added: ["first", "third"], didNotFit: [], failed: ["second"] });
      assert.deepEqual(yield* add(first.failed, null), {
        added: ["second"],
        didNotFit: [],
        failed: [],
      });
      assert.deepEqual(loads, ["first", "second", "third", "second"]);
      assert.lengthOf(files, 3);
    }),
  );

  it.effect("counts what does not fit in one message", () =>
    Effect.gen(function* () {
      const items = Array.from({ length: 101 }, (_, index) => index);
      const result = yield* addThreadAttachmentsToDraft({
        items,
        draft: makeDraft(1).draft,
        load: () => Effect.succeed(file),
      });
      assert.deepEqual(result, { added: items.slice(0, 99), didNotFit: [99, 100], failed: [] });
    }),
  );
});
