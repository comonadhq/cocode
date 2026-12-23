import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthSessionState,
} from "@cocode/contracts/auth";
import { EnvironmentScopeRequiredError } from "@cocode/contracts/environmentConnectHttp";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-react-native";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  DEFAULT_INTENT_WAIT_MS,
  runScheduledTaskIntent,
  waitForEnvironmentScope,
} from "./intentAuthorization";

const BASE_EPOCH_MS = 1_700_000_000_000;

const SESSION_AUTH: AuthSessionState["auth"] = {
  policy: "remote-reachable",
  bootstrapMethods: [],
  sessionMethods: [],
  sessionCookieName: "cocode_session",
};

const OPERATE_SESSION: AuthSessionState = {
  authenticated: true,
  auth: SESSION_AUTH,
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
  permissions: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
};

const READ_ONLY_SESSION: AuthSessionState = {
  authenticated: true,
  auth: SESSION_AUTH,
  scopes: [AuthOrchestrationReadScope],
  permissions: [AuthOrchestrationReadScope],
};

function setup(
  initial: AsyncResult.AsyncResult<AuthSessionState, unknown> = AsyncResult.initial(true),
) {
  vi.useFakeTimers();
  vi.setSystemTime(BASE_EPOCH_MS);
  const registry = AtomRegistry.make();
  const sessionAtom = Atom.make<AsyncResult.AsyncResult<AuthSessionState, unknown>>(initial);
  return {
    registry,
    sessionAtom,
    [Symbol.dispose]() {
      registry.dispose();
      vi.useRealTimers();
    },
  };
}

describe("runScheduledTaskIntent", () => {
  it("waits for an initially loading session and runs once AuthOrchestrationOperateScope is granted", async () => {
    using harness = setup(AsyncResult.initial(true));
    const execute = vi.fn(async () => AsyncResult.success({ task: { title: "Morning brief" } }));

    const pending = runScheduledTaskIntent({
      registry: harness.registry,
      sessionAtom: harness.sessionAtom,
      expiresAt: BASE_EPOCH_MS + 15_000,
      m: mSource,
      execute,
    });

    await vi.advanceTimersByTimeAsync(1_000);
    expect(execute).not.toHaveBeenCalled();

    harness.registry.set(harness.sessionAtom, AsyncResult.success(OPERATE_SESSION));

    await expect(pending).resolves.toEqual({
      ok: true,
      message: "Started Morning brief.",
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("denies with a permission error once a loading session resolves without AuthOrchestrationOperateScope", async () => {
    using harness = setup(AsyncResult.initial(true));
    const execute = vi.fn(async () => AsyncResult.success({ task: { title: "Morning brief" } }));

    const pending = runScheduledTaskIntent({
      registry: harness.registry,
      sessionAtom: harness.sessionAtom,
      expiresAt: BASE_EPOCH_MS + 15_000,
      m: mSource,
      execute,
    });

    harness.registry.set(harness.sessionAtom, AsyncResult.success(READ_ONLY_SESSION));

    await expect(pending).resolves.toEqual({
      ok: false,
      message: "You do not have permission to run scheduled tasks in this environment.",
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it("returns an expired reply instead of a permission denial when the session stays loading past the deadline", async () => {
    using harness = setup(AsyncResult.initial(true));
    const execute = vi.fn(async () => AsyncResult.success({ task: { title: "Morning brief" } }));

    const pending = runScheduledTaskIntent({
      registry: harness.registry,
      sessionAtom: harness.sessionAtom,
      expiresAt: BASE_EPOCH_MS + 5_000,
      m: mSource,
      execute,
    });

    await vi.advanceTimersByTimeAsync(5_000);

    await expect(pending).resolves.toEqual({
      ok: false,
      message: "That took too long, so CoCode didn't do it. Try again.",
    });
    harness.registry.set(harness.sessionAtom, AsyncResult.success(OPERATE_SESSION));
    expect(execute).not.toHaveBeenCalled();
  });

  it("returns a connection failure instead of a permission denial when the session fails to load", async () => {
    using harness = setup(AsyncResult.initial(true));
    const execute = vi.fn(async () => AsyncResult.success({ task: { title: "Morning brief" } }));

    const pending = runScheduledTaskIntent({
      registry: harness.registry,
      sessionAtom: harness.sessionAtom,
      expiresAt: BASE_EPOCH_MS + 15_000,
      m: mSource,
      execute,
    });

    harness.registry.set(
      harness.sessionAtom,
      AsyncResult.fail(new Error("Network request failed")),
    );

    await expect(pending).resolves.toEqual({
      ok: false,
      message: "CoCode couldn't connect to that environment. Check that it's connected.",
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it("returns a permission denial when the host explicitly rejects the session scope", async () => {
    using harness = setup(AsyncResult.initial(true));
    const execute = vi.fn(async () => AsyncResult.success({ task: { title: "Morning brief" } }));

    const pending = runScheduledTaskIntent({
      registry: harness.registry,
      sessionAtom: harness.sessionAtom,
      expiresAt: BASE_EPOCH_MS + 15_000,
      m: mSource,
      execute,
    });

    harness.registry.set(
      harness.sessionAtom,
      AsyncResult.fail(
        new EnvironmentScopeRequiredError({
          code: "insufficient_scope",
          requiredScope: AuthOrchestrationOperateScope,
          traceId: "trace-1",
        }),
      ),
    );

    await expect(pending).resolves.toEqual({
      ok: false,
      message: "You do not have permission to run scheduled tasks in this environment.",
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it("waits through a reconnecting session state before checking grants", async () => {
    using harness = setup(AsyncResult.success(READ_ONLY_SESSION, { waiting: true }));
    const execute = vi.fn(async () => AsyncResult.success({ task: { title: "Morning brief" } }));

    const pending = runScheduledTaskIntent({
      registry: harness.registry,
      sessionAtom: harness.sessionAtom,
      expiresAt: BASE_EPOCH_MS + 15_000,
      m: mSource,
      execute,
    });

    await vi.advanceTimersByTimeAsync(500);
    expect(execute).not.toHaveBeenCalled();

    harness.registry.set(harness.sessionAtom, AsyncResult.success(OPERATE_SESSION));

    await expect(pending).resolves.toEqual({
      ok: true,
      message: "Started Morning brief.",
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("skips execution immediately when the intent deadline has already passed", async () => {
    using harness = setup(AsyncResult.success(OPERATE_SESSION));
    const execute = vi.fn(async () => AsyncResult.success({ task: { title: "Morning brief" } }));

    await expect(
      runScheduledTaskIntent({
        registry: harness.registry,
        sessionAtom: harness.sessionAtom,
        expiresAt: BASE_EPOCH_MS,
        m: mSource,
        execute,
      }),
    ).resolves.toEqual({
      ok: false,
      message: "That took too long, so CoCode didn't do it. Try again.",
    });
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("waitForEnvironmentScope", () => {
  it("falls back to the default timeout when expiresAt is omitted", async () => {
    using harness = setup(AsyncResult.initial(false));

    const pending = waitForEnvironmentScope({
      registry: harness.registry,
      sessionAtom: harness.sessionAtom,
      scope: AuthOrchestrationOperateScope,
      expiresAt: undefined,
    });

    await vi.advanceTimersByTimeAsync(DEFAULT_INTENT_WAIT_MS);

    await expect(pending).resolves.toEqual({ status: "expired" });
  });
});
