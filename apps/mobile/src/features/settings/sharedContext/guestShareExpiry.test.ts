import { SharedContextPage, createManagedRelaySession } from "@cocode/client-runtime/relay";
import { EnvironmentId, ProjectId, ThreadId } from "@cocode/contracts";
import { AccountQueryResult } from "@cocode/contracts/sharedContext";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import type { AppStateStatus } from "react-native";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: vi.fn() },
}));

import {
  createGuestShareExpirySubscription,
  guestShareEvaluationNow,
  type AppStateListenerSource,
} from "./guestShareExpiry";

const decodeResult = Schema.decodeSync(AccountQueryResult);

function makeFakeAppState() {
  const listeners = new Set<(state: AppStateStatus) => void>();
  const source: AppStateListenerSource = {
    addEventListener: (_type, listener) => {
      listeners.add(listener);
      return {
        remove: () => {
          listeners.delete(listener);
        },
      };
    },
  };
  return {
    source,
    listenerCount: () => listeners.size,
    emit: (state: AppStateStatus) => {
      for (const listener of listeners) listener(state);
    },
  };
}

function makeReadyAccount(options?: { readonly ownerOptIn?: boolean }) {
  const envA = EnvironmentId.make("env-a");
  const projectA = ProjectId.make("proj-a");
  const threadA = ThreadId.make("thread-guest");
  const decoded = decodeResult({
    _tag: "overview",
    overview: {
      accountId: "account-a",
      revision: 1,
      capabilities: { summary: true, suppressionPages: true, threadCaptureExclusion: true },
      controls: {
        capturePaused: false,
        captureChangedAt: 1,
        routine: {
          enabled: false,
          schedule: { localTime: "02:00", timeZone: "Europe/London" },
          profile: null,
          changedAt: 1,
        },
        exposures: options?.ownerOptIn
          ? [
              {
                target: { _tag: "thread", environmentId: envA, threadId: threadA },
                enabled: true,
                changedAt: 2,
              },
            ]
          : [],
        providerRoots: [],
      },
      sharedProjects: [{ sharedProjectId: "sp-1", name: "CoCode", changedAt: 1 }],
      links: [
        {
          environmentId: envA,
          localProjectId: projectA,
          sharedProjectId: "sp-1",
          state: "active",
          generation: 1,
          captureEnabled: true,
          captureChangedAt: 1,
        },
      ],
      environments: [{ environmentId: envA, state: "bound", lastSyncedRevision: 1 }],
      runs: [],
      deletions: [],
      suppressions: [],
      pendingRequests: [],
      reviewItems: 0,
      usage: { storedBytes: 1, limitBytes: 26_214_400, state: "ok" },
    },
  });
  if (decoded._tag !== "overview") throw new Error("expected overview");
  const session = createManagedRelaySession({
    accountId: "account-a",
    readClerkToken: async () => null,
  });
  return {
    envA,
    projectA,
    threadA,
    account: {
      kind: "ready" as const,
      session,
      sessionKey: "s1",
      partition: { relayOrigin: "https://relay.example.test", sessionEpoch: 1 },
      overview: decoded.overview,
      checkedAt: DateTime.makeUnsafe("2026-11-30T12:00:00.000Z"),
      refreshing: false,
      refreshError: null,
      pending: false,
    },
    environments: [
      {
        environmentId: envA,
        name: "Mac",
        connected: true,
        canWriteSettings: true,
        canReadFiles: true,
      },
    ],
  };
}

describe("[control:sco-s2-guest-expiry-mobile] mobile guest share expiry subscription", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("flips guest notice and default delivery at exact expiry, on renewal, on revocation, and on legacy shell", () => {
    vi.useFakeTimers();
    const startMs = Date.parse("2026-11-30T12:00:00.000Z");
    vi.setSystemTime(startMs);
    const { envA, projectA, threadA, account, environments } = makeReadyAccount();
    const appState = makeFakeAppState();

    const expiresAt = "2026-11-30T12:05:00.000Z";
    const sub = createGuestShareExpirySubscription(expiresAt, appState.source);
    let notifications = 0;
    const unsubscribe = sub.subscribe(() => {
      notifications += 1;
    });
    expect(appState.listenerCount()).toBe(1);
    expect(sub.getSnapshot()).toBe(false);

    const beforeControls = SharedContextPage.threadControls({
      account,
      thread: {
        environmentId: envA,
        threadId: threadA,
        projectId: projectA,
        guestShareExpiresAt: expiresAt,
      },
      environments,
      status: null,
      now: guestShareEvaluationNow(sub.deadlineMs, sub.getSnapshot()),
    });
    expect(beforeControls.guestNotice).toBe(SharedContextPage.THREAD_CAPTURE_COPY.guest);
    expect(beforeControls.delivery?.checked).toBe(false);

    // 1 ms before expiry: still active.
    vi.advanceTimersByTime(5 * 60_000 - 1);
    expect(sub.getSnapshot()).toBe(false);
    expect(notifications).toBe(0);

    // Exact expiry ms: notifies immediately and flips notice off / default delivery on.
    vi.advanceTimersByTime(1);
    expect(sub.getSnapshot()).toBe(true);
    expect(notifications).toBe(1);

    const expiredControls = SharedContextPage.threadControls({
      account,
      thread: {
        environmentId: envA,
        threadId: threadA,
        projectId: projectA,
        guestShareExpiresAt: expiresAt,
      },
      environments,
      status: null,
      now: guestShareEvaluationNow(sub.deadlineMs, sub.getSnapshot()),
    });
    expect(expiredControls.guestNotice).toBeNull();
    expect(expiredControls.delivery?.checked).toBe(true);
    unsubscribe();
    expect(appState.listenerCount()).toBe(0);

    // Renewal with a later deadline re-arms cleanly.
    const renewedAt = "2026-11-30T12:10:00.000Z";
    const renewedSub = createGuestShareExpirySubscription(renewedAt, appState.source);
    const unsubRenewed = renewedSub.subscribe(() => {});
    expect(renewedSub.getSnapshot()).toBe(false);
    const renewedControls = SharedContextPage.threadControls({
      account,
      thread: {
        environmentId: envA,
        threadId: threadA,
        projectId: projectA,
        guestShareExpiresAt: renewedAt,
      },
      environments,
      status: null,
      now: guestShareEvaluationNow(renewedSub.deadlineMs, renewedSub.getSnapshot()),
    });
    expect(renewedControls.guestNotice).toBe(SharedContextPage.THREAD_CAPTURE_COPY.guest);
    expect(renewedControls.delivery?.checked).toBe(false);
    unsubRenewed();

    // Revocation (null) attaches no AppState listener and marks guest share inactive.
    const revokedSub = createGuestShareExpirySubscription(null, appState.source);
    const unsubRevoked = revokedSub.subscribe(() => {});
    expect(appState.listenerCount()).toBe(0);
    const revokedControls = SharedContextPage.threadControls({
      account,
      thread: {
        environmentId: envA,
        threadId: threadA,
        projectId: projectA,
        guestShareExpiresAt: null,
      },
      environments,
      status: null,
      now: guestShareEvaluationNow(revokedSub.deadlineMs, revokedSub.getSnapshot()),
    });
    expect(revokedControls.guestShare).toBe("inactive");
    expect(revokedControls.guestNotice).toBeNull();
    expect(revokedControls.delivery?.checked).toBe(true);
    unsubRevoked();

    // Legacy shell (undefined) stays unknown and never fabricates a guest notice.
    const legacySub = createGuestShareExpirySubscription(undefined, appState.source);
    const legacyControls = SharedContextPage.threadControls({
      account,
      thread: {
        environmentId: envA,
        threadId: threadA,
        projectId: projectA,
        guestShareExpiresAt: undefined,
      },
      environments,
      status: null,
      now: guestShareEvaluationNow(legacySub.deadlineMs, legacySub.getSnapshot()),
    });
    expect(legacyControls.guestShare).toBe("unknown");
    expect(legacyControls.guestNotice).toBeNull();
  });

  it("refreshes deadline immediately on iOS foreground resume and preserves explicit owner opt-in", () => {
    vi.useFakeTimers();
    const startMs = Date.parse("2026-11-30T12:00:00.000Z");
    const expiresAt = "2026-11-30T12:05:00.000Z";
    vi.setSystemTime(startMs);

    const { envA, projectA, threadA, account, environments } = makeReadyAccount({
      ownerOptIn: true,
    });
    const appState = makeFakeAppState();
    const sub = createGuestShareExpirySubscription(expiresAt, appState.source);
    let notifications = 0;
    const unsubscribe = sub.subscribe(() => {
      notifications += 1;
    });

    const activeOptedIn = SharedContextPage.threadControls({
      account,
      thread: {
        environmentId: envA,
        threadId: threadA,
        projectId: projectA,
        guestShareExpiresAt: expiresAt,
      },
      environments,
      status: null,
      now: guestShareEvaluationNow(sub.deadlineMs, sub.getSnapshot()),
    });
    expect(activeOptedIn.guestNotice).toBe(SharedContextPage.THREAD_CAPTURE_COPY.guest);
    expect(activeOptedIn.delivery?.checked).toBe(true);

    // Simulate iOS background suspension: wall clock passes deadline without firing setTimeout.
    appState.emit("background");
    vi.setSystemTime(Date.parse(expiresAt));
    expect(sub.getSnapshot()).toBe(false);
    expect(notifications).toBe(0);

    // Returning to foreground triggers store.refresh() immediately.
    appState.emit("active");
    expect(sub.getSnapshot()).toBe(true);
    expect(notifications).toBe(1);

    const afterResume = SharedContextPage.threadControls({
      account,
      thread: {
        environmentId: envA,
        threadId: threadA,
        projectId: projectA,
        guestShareExpiresAt: expiresAt,
      },
      environments,
      status: null,
      now: guestShareEvaluationNow(sub.deadlineMs, sub.getSnapshot()),
    });
    expect(afterResume.guestNotice).toBeNull();
    expect(afterResume.delivery?.checked).toBe(true);
    unsubscribe();
  });
});
