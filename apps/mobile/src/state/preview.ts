import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@cocode/client-runtime/environment";
import { PREVIEW_STREAM_BASE_PATH } from "@cocode/client-runtime/preview/server-browser-stream";
import { createPreviewEnvironmentAtoms } from "@cocode/client-runtime/state/preview";
import { resolveDeviceHubAccess } from "@cocode/client-runtime/state/deviceHubAccess";
import { EnvironmentId, type ThreadId } from "@cocode/contracts/baseSchemas";
import {
  BUILT_IN_BROWSER_PROFILES,
  DEFAULT_BROWSER_PROFILE_ID,
  resolveBrowserProfiles,
  type BrowserProfile,
} from "@cocode/contracts/browserProfile";
import type {
  PreviewEvent,
  PreviewListResult,
  PreviewSessionSnapshot,
} from "@cocode/contracts/preview";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "./atom-registry";
import { useEnvironmentQuery } from "./query";
import { environmentSession, usePreparedConnection } from "./session";

export const previewEnvironment = createPreviewEnvironmentAtoms(connectionAtomRuntime);

interface ThreadPreviewTabs {
  readonly serverEpoch: string | null;
  readonly revision: number;
  readonly sessions: ReadonlyArray<PreviewSessionSnapshot>;
  readonly listed: boolean;
  readonly refreshCount: number;
}

const EMPTY_TABS: ThreadPreviewTabs = {
  serverEpoch: null,
  revision: 0,
  sessions: [],
  listed: false,
  refreshCount: 0,
};
const emptyTabsAtom = Atom.make(EMPTY_TABS).pipe(Atom.withLabel("mobile-preview-tabs:empty"));

const MAX_REPLAY_EVENTS = 200;

function applyEvent(current: ThreadPreviewTabs, event: PreviewEvent): ThreadPreviewTabs {
  if (event.revision <= current.revision) return current;
  const index = current.sessions.findIndex((session) => session.tabId === event.tabId);
  const sessions = [...current.sessions];
  if (event.type === "closed") {
    if (index !== -1) sessions.splice(index, 1);
  } else if (event.type === "failed") {
    const existing = sessions[index];
    if (existing) {
      sessions[index] = {
        ...existing,
        navStatus: {
          _tag: "LoadFailed",
          url: event.url,
          title: event.title,
          code: event.code,
          description: event.description,
        },
        canGoBack: event.canGoBack ?? existing.canGoBack,
        canGoForward: event.canGoForward ?? existing.canGoForward,
        updatedAt: event.createdAt,
      };
    }
  } else {
    sessions[index === -1 ? sessions.length : index] = event.snapshot;
  }
  return { ...current, serverEpoch: event.serverEpoch, revision: event.revision, sessions };
}

const PREVIEW_TABS_IDLE_TTL_MS = 5 * 60_000;

const threadPreviewTabsAtom = Atom.family((threadKey: string) => {
  const ref = parseScopedThreadKey(threadKey);
  if (ref === null) return emptyTabsAtom;
  const listAtom = previewEnvironment.list({
    environmentId: ref.environmentId,
    input: { threadId: ref.threadId },
  });
  const eventsAtom = previewEnvironment.events({ environmentId: ref.environmentId, input: {} });
  return Atom.make((get) => {
    let disposed = false;
    let sawLiveList = false;
    let state = EMPTY_TABS;
    // Lists can land after events they predate; replay newer events on each list.
    let list: PreviewListResult | null = null;
    let events: ReadonlyArray<PreviewEvent> = [];
    const publish = (next: ThreadPreviewTabs) => {
      if (next === state) return;
      state = next;
      get.setSelf(next);
    };
    const applyList = (result: PreviewListResult, fromSubscription: boolean) => {
      const refreshCount = fromSubscription ? state.refreshCount + 1 : state.refreshCount;
      if (list?.serverEpoch === result.serverEpoch && result.revision < list.revision) {
        return fromSubscription ? { ...state, refreshCount } : undefined;
      }
      list = result;
      events = events.filter(
        (event) => event.serverEpoch === result.serverEpoch && event.revision > result.revision,
      );
      return events.reduce<ThreadPreviewTabs>(applyEvent, {
        ...result,
        listed: true,
        refreshCount,
      });
    };
    get.addFinalizer(() => {
      disposed = true;
    });
    get.subscribe(listAtom, (result) => {
      if (result.waiting) return;
      if (AsyncResult.isSuccess(result)) {
        sawLiveList = true;
        const next = applyList(result.value, true);
        if (next) publish(next);
        return;
      }
      if (AsyncResult.isFailure(result)) {
        publish({ ...state, refreshCount: state.refreshCount + 1 });
      }
    });
    get.subscribe(eventsAtom, (result) => {
      if (!AsyncResult.isSuccess(result) || result.value.threadId !== ref.threadId) return;
      const event = result.value;
      if (list?.serverEpoch === event.serverEpoch && event.revision <= list.revision) return;
      events = [...events.slice(1 - MAX_REPLAY_EVENTS), event];
      // A restarted server resets revisions; only a fresh list is authoritative.
      if (state.serverEpoch !== null && event.serverEpoch !== state.serverEpoch) {
        get.refresh(listAtom);
        return;
      }
      publish(applyEvent(state, event));
    });
    get.mount(listAtom);
    get.mount(eventsAtom);
    const cached = get.once(listAtom);
    if (AsyncResult.isSuccess(cached)) state = applyList(cached.value, false) ?? state;
    if (!sawLiveList && !AsyncResult.isInitial(cached) && !cached.waiting) {
      queueMicrotask(() => {
        if (disposed || sawLiveList) return;
        const current = get.once(listAtom);
        if (!AsyncResult.isInitial(current) && !current.waiting) get.refresh(listAtom);
      });
    }
    return state;
  }).pipe(
    Atom.setIdleTTL(PREVIEW_TABS_IDLE_TTL_MS),
    Atom.withLabel(`mobile-preview-tabs:${threadKey}`),
  );
});

interface ServerBrowserTabs {
  readonly tabs: ReadonlyArray<PreviewSessionSnapshot>;
  readonly loaded: boolean;
}

const sameServerBrowserTabs = (previous: ServerBrowserTabs, next: ServerBrowserTabs) =>
  previous.loaded === next.loaded &&
  previous.tabs.length === next.tabs.length &&
  previous.tabs.every((tab, index) => tab === next.tabs[index]);

// A list or event that leaves the thread's server tabs as they were notifies no one, so the
// thread screen does not re-render each time it reads the list again.
const serverBrowserTabsAtom = Atom.family((threadKey: string) =>
  Atom.make((get): ServerBrowserTabs => {
    const tabs = get(threadPreviewTabsAtom(threadKey));
    return {
      tabs: tabs.sessions.filter((session) => session.runtime === "server"),
      loaded: tabs.listed,
    };
  }).pipe(Atom.withEquality(sameServerBrowserTabs), Atom.setIdleTTL(1_000)),
);
const emptyServerBrowserTabsAtom = Atom.make<ServerBrowserTabs>({ tabs: [], loaded: false });
const serverBrowserTabCountAtom = Atom.family((threadKey: string) =>
  Atom.make((get) => get(serverBrowserTabsAtom(threadKey)).tabs.length),
);
const threadPreviewRefreshCountAtom = Atom.family((threadKey: string) =>
  Atom.make((get) => get(threadPreviewTabsAtom(threadKey)).refreshCount).pipe(
    Atom.setIdleTTL(1_000),
  ),
);
const noServerBrowserTabsAtom = Atom.make(0);

export function useThreadPreviewRefreshCount(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}): number {
  return useAtomValue(
    threadPreviewRefreshCountAtom(
      scopedThreadKey({ environmentId: input.environmentId, threadId: input.threadId }),
    ),
  );
}

export function refreshThreadPreviewTabs(environmentId: EnvironmentId, threadId: ThreadId): void {
  appAtomRegistry.refresh(previewEnvironment.list({ environmentId, input: { threadId } }));
}

export function useThreadServerBrowserTabs(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly enabled: boolean;
}): ServerBrowserTabs {
  return useAtomValue(
    input.enabled
      ? serverBrowserTabsAtom(
          scopedThreadKey({ environmentId: input.environmentId, threadId: input.threadId }),
        )
      : emptyServerBrowserTabsAtom,
  );
}

/** How many server browser tabs the thread has, for screens that only show the count. */
export function useThreadServerBrowserTabCount(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly enabled: boolean;
}): number {
  return useAtomValue(
    input.enabled
      ? serverBrowserTabCountAtom(
          scopedThreadKey({ environmentId: input.environmentId, threadId: input.threadId }),
        )
      : noServerBrowserTabsAtom,
  );
}

// The earliest time the next access request may go out.
const previewStreamNotBeforeAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(0).pipe(Atom.withLabel(`mobile-preview-stream-retry:${environmentId}`)),
);

const previewStreamAccessAtom = Atom.family((environmentId: EnvironmentId) =>
  connectionAtomRuntime
    .atom((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(environmentId)),
      );
      const notBefore = get(previewStreamNotBeforeAtom(environmentId));
      if (prepared === null) return Effect.never;
      const resolve = resolveDeviceHubAccess({ prepared, hubBasePath: PREVIEW_STREAM_BASE_PATH });
      // A recompute interrupts the wait, so only the newest retry resolves.
      const wait = notBefore - Date.now();
      return wait > 0 ? Effect.andThen(Effect.sleep(wait), resolve) : resolve;
    })
    .pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`mobile-preview-stream-access:${environmentId}`)),
);

/** Resolves fresh stream access once `delayMs` has passed. */
function retryPreviewStreamAccess(environmentId: EnvironmentId, delayMs: number) {
  appAtomRegistry.set(previewStreamNotBeforeAtom(environmentId), Date.now() + delayMs);
}

export function usePreviewStreamAccess(environmentId: EnvironmentId) {
  const prepared = usePreparedConnection(environmentId);
  const query = useEnvironmentQuery(previewStreamAccessAtom(environmentId));
  const access = query.data && query.error === null && Option.isSome(prepared) ? query.data : null;
  return {
    access,
    error: query.error,
    refresh: query.refresh,
    retryAfter: (delayMs: number) => retryPreviewStreamAccess(environmentId, delayMs),
  };
}

interface EnvironmentBrowserProfilesState {
  readonly profiles: ReadonlyArray<BrowserProfile>;
  readonly fallbackProfileId: string;
  readonly catalogComplete: boolean;
}

const EMPTY_BROWSER_PROFILES: EnvironmentBrowserProfilesState = {
  profiles: BUILT_IN_BROWSER_PROFILES,
  fallbackProfileId: DEFAULT_BROWSER_PROFILE_ID,
  catalogComplete: false,
};

const emptyBrowserProfilesAtom = Atom.make(EMPTY_BROWSER_PROFILES).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-preview-profiles:empty"),
);

const environmentBrowserProfilesAtom = Atom.family((environmentIdsKey: string) =>
  Atom.make((get): EnvironmentBrowserProfilesState => {
    const environmentIds =
      environmentIdsKey === ""
        ? []
        : environmentIdsKey.split("\n").map((id) => EnvironmentId.make(id));
    const results = environmentIds.map((environmentId) =>
      get(previewEnvironment.listProfiles({ environmentId, input: {} })),
    );
    const seen = new Set<string>();
    const combined: BrowserProfile[] = [];
    let fallbackProfileId: string = DEFAULT_BROWSER_PROFILE_ID;
    let sawDefault = false;
    for (const result of results) {
      if (!AsyncResult.isSuccess(result)) continue;
      if (!sawDefault) {
        fallbackProfileId = result.value.defaultProfileId;
        sawDefault = true;
      }
      for (const profile of result.value.profiles) {
        if (seen.has(profile.id)) continue;
        seen.add(profile.id);
        combined.push(profile);
      }
    }
    return {
      profiles: resolveBrowserProfiles(combined),
      fallbackProfileId,
      catalogComplete: environmentIds.length > 0 && results.every(AsyncResult.isSuccess),
    };
  }).pipe(Atom.withLabel(`mobile-preview-profiles:${environmentIdsKey}`)),
);

export function useEnvironmentBrowserProfiles(
  environmentIds: ReadonlyArray<EnvironmentId>,
): EnvironmentBrowserProfilesState {
  const key = [...new Set(environmentIds)].join("\n");
  return useAtomValue(key === "" ? emptyBrowserProfilesAtom : environmentBrowserProfilesAtom(key));
}
