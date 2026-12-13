import {
  AuthOrchestrationReadScope,
  AuthFilesystemReadScope,
  EnvironmentId,
  type AuthEnvironmentScope,
} from "@cocode/contracts";
import { createRootRoute, createRouter, createMemoryHistory } from "@tanstack/react-router";
import { Atom, AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { startPermissionUpdateNotices } from "./PermissionUpdateNotice";

const state = vi.hoisted(() => ({
  add: vi.fn(({ title }: { title: string }) => title),
  close: vi.fn(),
  save: vi.fn(),
}));
vi.mock("./ui/toast", () => ({ toastManager: state }));
vi.mock("../hooks/useLocalStorage", () => ({
  getLocalStorageItem: () => null,
  setLocalStorageItem: state.save,
}));
vi.mock("../state/presentation", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentSummaries: {
      identitiesAtom: Atom.make(
        ["one", "two"].map((environmentId) => ({ environmentId, label: environmentId })),
      ),
      environmentIdsAtom: Atom.make(["one", "two"]),
    },
  };
});
vi.mock("../state/session", () => ({
  environmentSession: { sessionStateAtom: (id: EnvironmentId) => session(id) },
}));
const result = (permission: AuthEnvironmentScope, waiting = false) =>
  AsyncResult.success({ authenticated: true, permissions: [permission] }, { waiting });
const session = Atom.family((_id: EnvironmentId) => Atom.make(result(AuthOrchestrationReadScope)));
it("[control:sync-fix-51693] withdraws only the notice of a settled scoped connection without recording dismissal", () => {
  state.add.mockClear();
  state.close.mockClear();
  state.save.mockClear();
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  using _end = { [Symbol.dispose]: startPermissionUpdateNotices(router) };
  const one = session(EnvironmentId.make("one"));
  expect(state.add.mock.calls.map(([notice]) => notice.title)).toEqual([
    "Permissions have changed for one",
    "Permissions have changed for two",
  ]);
  appAtomRegistry.set(one, result(AuthFilesystemReadScope, true));
  expect(state.close).not.toHaveBeenCalled();
  appAtomRegistry.set(one, result(AuthFilesystemReadScope));
  expect(state.close.mock.calls).toEqual([["Permissions have changed for one"]]);
  expect(state.save).not.toHaveBeenCalled();
});
