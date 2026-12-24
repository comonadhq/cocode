import { EnvironmentId, ThreadId } from "@cocode/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => {
  const listAtoms = new Map<string, Atom.Writable<AsyncResult.AsyncResult<unknown, unknown>>>();
  let eventsAtom: Atom.Writable<AsyncResult.AsyncResult<unknown, unknown>> | null = null;
  return {
    listAtoms,
    getEventsAtom: () => {
      eventsAtom ??= Atom.make<AsyncResult.AsyncResult<unknown, unknown>>(AsyncResult.initial());
      return eventsAtom;
    },
  };
});

vi.mock("@effect/atom-react", () => ({
  useAtomValue: <A>(atom: Atom.Atom<A>) => appAtomRegistry.get(atom),
}));

vi.mock("../connection/runtime", () => ({
  connectionAtomRuntime: { atom: () => Atom.make(AsyncResult.initial()) },
}));

vi.mock("@cocode/client-runtime/state/preview", () => ({
  createPreviewEnvironmentAtoms: () => ({
    list: ({ input }: { readonly input: { readonly threadId: ThreadId } }) => {
      const existing = mocks.listAtoms.get(input.threadId);
      if (existing) return existing;
      const created = Atom.make<AsyncResult.AsyncResult<unknown, unknown>>(AsyncResult.initial());
      mocks.listAtoms.set(input.threadId, created);
      return created;
    },
    events: () => mocks.getEventsAtom(),
  }),
}));

vi.mock("./session", () => ({
  environmentSession: { preparedConnectionValueAtom: () => Atom.make(null) },
  usePreparedConnection: () => null,
}));

vi.mock("./query", () => ({
  useEnvironmentQuery: () => ({ data: null, error: null, refresh: vi.fn() }),
}));

import { appAtomRegistry } from "./atom-registry";
import { useThreadPreviewRefreshCount, useThreadServerBrowserTabs } from "./preview";

const environmentId = EnvironmentId.make("env-1");

it("keeps live browser tabs for five minutes after the thread closes, then asks for them again", async () => {
  vi.useFakeTimers();
  using _timers = { [Symbol.dispose]: () => void vi.useRealTimers() };
  const threadId = ThreadId.make("thread-reopened");
  const tab = (tabId: string) => ({ tabId, runtime: "server" });
  const listed = (revision: number, tabId: string) =>
    AsyncResult.success({ serverEpoch: "epoch-1", revision, sessions: [tab(tabId)] });
  let requests = 0;
  const listAtom = Atom.writable<
    AsyncResult.AsyncResult<unknown, unknown>,
    AsyncResult.AsyncResult<unknown, unknown>
  >(
    () => {
      requests += 1;
      return AsyncResult.initial(true);
    },
    (context, result) => context.setSelf(result),
  );
  mocks.listAtoms.set(threadId, listAtom);
  const openTabs = () =>
    useThreadServerBrowserTabs({ environmentId, threadId, enabled: true }).tabs.map(
      ({ tabId }) => tabId,
    );

  expect(openTabs()).toEqual([]);
  appAtomRegistry.set(listAtom, listed(1, "first"));
  expect(openTabs()).toEqual(["first"]);

  await vi.advanceTimersByTimeAsync(4 * 60_000);
  appAtomRegistry.set(
    mocks.getEventsAtom(),
    AsyncResult.success({
      type: "opened",
      threadId,
      tabId: "second",
      snapshot: tab("second"),
      serverEpoch: "epoch-1",
      revision: 2,
    }),
  );
  expect(openTabs()).toEqual(["first", "second"]);
  expect(requests).toBe(1);

  await vi.advanceTimersByTimeAsync(6 * 60_000);
  expect(openTabs()).toEqual([]);
  expect(requests).toBe(2);
});

describe("thread preview refresh count", () => {
  it("[control:sync-fix-48443] keeps the initial list in flight and revalidates settled cache entries", async () => {
    const waiting = ThreadId.make("waiting");
    const settled = ThreadId.make("settled");
    const list = (threadId: ThreadId, initial: AsyncResult.AsyncResult<unknown, unknown>) => {
      const atom = Atom.make<AsyncResult.AsyncResult<unknown, unknown>>(initial);
      mocks.listAtoms.set(threadId, atom);
      return atom;
    };
    const cold = list(waiting, AsyncResult.initial(true));
    const cached = list(
      settled,
      AsyncResult.success({ serverEpoch: "epoch-1", revision: 1, sessions: [] }),
    );
    using refresh = vi.spyOn(appAtomRegistry, "refresh");
    expect(useThreadPreviewRefreshCount({ environmentId, threadId: waiting })).toBe(0);
    expect(useThreadPreviewRefreshCount({ environmentId, threadId: settled })).toBe(0);
    await Promise.resolve();
    expect(
      refresh.mock.calls.map(([atom]) =>
        atom === cold ? "cold" : atom === cached ? "cached" : "other",
      ),
    ).toEqual(["cached"]);
  });

  it("ignores waiting cached list snapshots and increments only when a fresh list settles [control:b01-preview-refresh-waiting]", () => {
    const threadId = ThreadId.make("thread-waiting-success");
    const cached = AsyncResult.success({
      serverEpoch: "epoch-1",
      revision: 1,
      sessions: [],
    });
    const listAtom = Atom.make<AsyncResult.AsyncResult<unknown, unknown>>(cached);
    mocks.listAtoms.set(threadId, listAtom);

    expect(useThreadPreviewRefreshCount({ environmentId, threadId })).toBe(0);

    appAtomRegistry.set(listAtom, AsyncResult.waiting(cached));
    expect(useThreadPreviewRefreshCount({ environmentId, threadId })).toBe(0);

    appAtomRegistry.set(
      listAtom,
      AsyncResult.success({
        serverEpoch: "epoch-1",
        revision: 2,
        sessions: [],
      }),
    );
    expect(useThreadPreviewRefreshCount({ environmentId, threadId })).toBe(1);
  });

  it("increments refreshCount when a refreshed list settles with failure so pending holds do not wedge", () => {
    const threadId = ThreadId.make("thread-waiting-failure");
    const cached = AsyncResult.success({
      serverEpoch: "epoch-1",
      revision: 1,
      sessions: [],
    });
    const listAtom = Atom.make<AsyncResult.AsyncResult<unknown, unknown>>(cached);
    mocks.listAtoms.set(threadId, listAtom);

    expect(useThreadPreviewRefreshCount({ environmentId, threadId })).toBe(0);

    const failure = AsyncResult.failure(Cause.fail(new Error("RPC failed")));
    appAtomRegistry.set(listAtom, AsyncResult.waiting(failure));
    expect(useThreadPreviewRefreshCount({ environmentId, threadId })).toBe(0);

    appAtomRegistry.set(listAtom, failure);
    expect(useThreadPreviewRefreshCount({ environmentId, threadId })).toBe(1);
  });
});
