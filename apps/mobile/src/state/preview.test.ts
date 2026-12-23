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
import { useThreadPreviewRefreshCount } from "./preview";

const environmentId = EnvironmentId.make("env-1");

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
