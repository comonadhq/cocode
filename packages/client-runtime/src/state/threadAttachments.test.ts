import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
} from "@cocode/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2ThreadShell,
} from "@cocode/contracts/orchestrationV2";
import type {
  ThreadAttachmentEntry,
  ThreadAttachmentInUseReason,
  ThreadAttachmentsListInput,
  ThreadAttachmentsListResult,
} from "@cocode/contracts/threadAttachments";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";

import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { EnvironmentRegistry } from "../connection/registry.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionTarget,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  addThreadAttachmentsToDraft,
  createThreadAttachmentAtoms,
  deleteThreadAttachments,
  forksMadeAfter,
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
    const launchedIdle = shell("launched", null);
    const itsAgent = shell("launched-agent", "launched", { activeRunId: RunId.make("run:agent") });
    const asked = shell("root", null);
    assert.deepEqual(threadTreeActivity([asked, launchedIdle, itsAgent], root, [launchedIdle.id]), {
      running: true,
      signature: "root:idle:null",
    });
    assert.isFalse(threadTreeActivity([asked, launchedIdle, itsAgent], root, []).running);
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

describe("deleteThreadAttachments", () => {
  const refusal = (
    attachmentsInUse?: ReadonlyArray<string>,
    attachmentsInUseReason: ThreadAttachmentInUseReason = "agent-running",
  ) =>
    new OrchestrationV2DispatchCommandError({
      commandId: CommandId.make("command"),
      commandType: "thread.attachments.remove",
      message: "refused",
      ...(attachmentsInUse === undefined ? {} : { attachmentsInUse, attachmentsInUseReason }),
    });

  it.effect(
    "removes the free files, and names those in use, those not sent yet and those that failed",
    () =>
      Effect.gen(function* () {
        const other = ThreadId.make("other");
        const waiting = ThreadId.make("waiting");
        const [free, busy, alsoFree] = [entry("free"), entry("busy"), entry("also-free")];
        const [unsent, sentLater] = [entry("unsent", waiting), entry("sent", waiting)];
        const elsewhere = entry("elsewhere", other);
        const offline = refusal();
        const sent: Array<readonly [string, ReadonlyArray<string>]> = [];
        const result = yield* deleteThreadAttachments({
          entries: [
            free,
            busy,
            alsoFree,
            elsewhere,
            unsent,
            sentLater,
            { ...free, key: "shown-image:hash:message" },
          ],
          remove: ({ threadId, keys }) => {
            sent.push([threadId, keys]);
            if (threadId === other) return Effect.fail(offline);
            if (keys.includes("attachment:unsent")) {
              return Effect.fail(refusal(["attachment:unsent"], "message-not-sent"));
            }
            return keys.includes("attachment:busy")
              ? Effect.fail(refusal(["attachment:busy"]))
              : Effect.void;
          },
        });
        assert.deepEqual(result, {
          deleted: [free, alsoFree, sentLater],
          inUse: [busy],
          notSent: [unsent],
          failed: [elsewhere],
          error: Option.some(offline),
        });
        assert.deepEqual(
          sent.filter(([threadId]) => threadId === root),
          [
            [root, ["attachment:free", "attachment:busy", "attachment:also-free"]],
            [root, ["attachment:free", "attachment:also-free"]],
          ],
        );
      }),
  );

  it.effect.each([
    {
      end: "a lost connection",
      remove: Effect.interrupt,
      message: "The environment is not connected.",
    },
    {
      end: "an answer that nobody can read",
      remove: Effect.die(new Error("Unknown reason")),
      message: "Unknown reason",
    },
  ])("names the files that failed after $end", ({ remove, message }) =>
    Effect.gen(function* () {
      const file = entry("file");
      const { deleted, failed, error } = yield* deleteThreadAttachments({
        entries: [file],
        remove: () => remove,
      });
      assert.deepEqual({ deleted, failed }, { deleted: [], failed: [file] });
      assert.include(Option.getOrThrow(error), { message });
    }),
  );
});

describe("forksMadeAfter", () => {
  it("follows forks of forks that started after the file, and no side chat", () => {
    const at = (time: string) => DateTime.makeUnsafe(`2026-12-24T${time}:00.000Z`);
    const fork = (id: string, of: string, createdAt: string, sideChat = false) => ({
      ...v2ThreadShell,
      id: ThreadId.make(id),
      createdAt: at(createdAt),
      lineage: { ...v2ThreadShell.lineage, ...(sideChat ? { sideChat: true } : {}) },
      forkedFrom: { type: "run" as const, threadId: ThreadId.make(of), runId: RunId.make("run") },
    });
    const shells = [
      fork("before", "root", "10:00"),
      fork("after", "root", "12:00"),
      fork("after-again", "after", "13:00"),
      fork("aside", "root", "12:00", true),
    ];
    assert.deepEqual(
      forksMadeAfter(shells, [{ threadId: root, createdAt: at("11:00") }]).map(String),
      ["after", "after-again"],
    );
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

it.effect("maker and name searches each start with their own first page", () =>
  Effect.gen(function* () {
    const environmentId = EnvironmentId.make("remote");
    const asked: ThreadAttachmentsListInput[] = [];
    const session = yield* SubscriptionRef.make(
      Option.some({
        client: {
          [ORCHESTRATION_V2_WS_METHODS.listThreadAttachments]: (
            input: ThreadAttachmentsListInput,
          ) =>
            Effect.promise(async () => {
              asked.push(input);
              return {
                entries: [],
                nextCursor: input.cursor === undefined ? "next" : null,
                total: 0,
                threads: [],
                remoteTasks: [],
              };
            }),
        },
      } as unknown as RpcSession),
    );
    const state = yield* SubscriptionRef.make<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      phase: "connected",
    });
    const supervisor = EnvironmentSupervisor.of({
      target: new BearerConnectionTarget({ environmentId, label: "Test", connectionId: "test" }),
      state,
      session,
    } as EnvironmentSupervisor["Service"]);
    const runtime = Atom.runtime(
      Layer.succeed(EnvironmentRegistry, {
        run: (_, effect) => Effect.provideService(effect, EnvironmentSupervisor, supervisor),
        followStream: (_, stream) =>
          Stream.provideService(stream, EnvironmentSupervisor, supervisor),
      } as EnvironmentRegistry["Service"]),
    );
    const registry = AtomRegistry.make();
    yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
    const lists = createThreadAttachmentAtoms(runtime, () => Atom.make([]));
    const input = { threadId: root, scope: "tree" } as const;
    const target = { environmentId, input };
    const pages = lists.pages(target);
    registry.mount(pages);
    const read = AtomRegistry.getResult(registry, pages, { suspendOnWaiting: true });
    yield* read;
    lists.loadMore(registry, target);
    yield* read;
    for (const filter of [{ maker: "agent" }, { query: "Report" }] as const) {
      const filtered = lists.pages({ environmentId, input: { ...input, ...filter } });
      registry.mount(filtered);
      yield* AtomRegistry.getResult(registry, filtered, { suspendOnWaiting: true });
    }
    assert.deepEqual(asked, [
      input,
      input,
      { ...input, cursor: "next" },
      { ...input, maker: "agent" },
      { ...input, query: "Report" },
    ]);
  }),
);
