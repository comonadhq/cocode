import { describe, expect, it } from "vite-plus/test";

import {
  type CloudAccountSource,
  type CloudAccountState,
  createCloudAccountService,
} from "./cloudAccountService.ts";

type Emit = (
  user: { readonly id: string } | null | undefined,
  clientId?: string,
  signedInSessions?: ReadonlyArray<unknown>,
) => void;

function makeSource() {
  let listener: Parameters<CloudAccountSource["addListener"]>[0] | null = null;
  const source: CloudAccountSource = {
    addListener: (next) => {
      listener = next;
      return () => {
        listener = null;
      };
    },
  };
  const emit: Emit = (user, clientId = "client_1", signedInSessions = []) =>
    listener?.({ user, client: { id: clientId, signedInSessions } });
  return { source, emit, isSubscribed: () => listener !== null };
}

function makeService() {
  const log: string[] = [];
  const activated: Array<PromiseWithResolvers<void>> = [];
  const cleanedUp: Array<PromiseWithResolvers<void>> = [];
  const gates = new Map<
    string,
    { readonly started: PromiseWithResolvers<void>; readonly release: PromiseWithResolvers<void> }
  >();
  const states: CloudAccountState["_tag"][] = [];
  const service = createCloudAccountService<CloudAccountSource>({
    onStateChange: (state) => states.push(state._tag),
    deactivate: () => log.push("deactivate"),
    detach: () => log.push("detach"),
    onSignOutTransition: () => log.push("signOutTransition"),
    cleanUp: async ({ accountId }) => {
      log.push(`cleanUp:${accountId}`);
      cleanedUp.shift()?.resolve();
    },
    prepare: async ({ accountId }) => {
      log.push(`prepare:${accountId}`);
      const gate = gates.get(accountId);
      gate?.started.resolve();
      await gate?.release.promise;
    },
    activate: ({ accountId, isAccountTransition }) => {
      log.push(`activate:${accountId}:${isAccountTransition}`);
      activated.shift()?.resolve();
    },
  });
  const nextActivation = () => {
    const deferred = Promise.withResolvers<void>();
    activated.push(deferred);
    return deferred.promise;
  };
  const nextCleanUp = () => {
    const deferred = Promise.withResolvers<void>();
    cleanedUp.push(deferred);
    return deferred.promise;
  };
  const gate = (accountId: string) => {
    const deferred = {
      started: Promise.withResolvers<void>(),
      release: Promise.withResolvers<void>(),
    };
    gates.set(accountId, deferred);
    return deferred;
  };
  return { service, log, states, nextActivation, nextCleanUp, gate };
}

describe("createCloudAccountService", () => {
  it("activates once per account however often Clerk emits", async () => {
    const { service, log, nextActivation } = makeService();
    const { source, emit } = makeSource();
    service.attach(source);

    emit(undefined);
    expect(service.getState()).toEqual({ _tag: "Unobserved" });
    const activation = nextActivation();
    emit({ id: "a" });
    emit({ id: "a" });
    expect(service.getState()).toEqual({ _tag: "Activating", accountId: "a" });
    await activation;

    expect(service.getState()).toEqual({ _tag: "Active", accountId: "a" });
    expect(log).toEqual(["prepare:a", "activate:a:false"]);
  });

  it("drops credentials synchronously and cleans up before activating the next account", async () => {
    const { service, log, nextActivation } = makeService();
    const { source, emit } = makeSource();
    service.attach(source);
    const first = nextActivation();
    emit({ id: "a" });
    await first;
    log.length = 0;

    const second = nextActivation();
    emit({ id: "b" });
    expect(log).toEqual(["deactivate"]);
    await second;

    expect(log).toEqual(["deactivate", "cleanUp:a", "prepare:b", "activate:b:true"]);
  });

  it("cleans up on sign-out, including a signed-out first observation", async () => {
    const { service, log, nextActivation, nextCleanUp } = makeService();
    const { source, emit } = makeSource();
    service.attach(source);

    const initialCleanUp = nextCleanUp();
    emit(null);
    await initialCleanUp;
    expect(log).toEqual(["deactivate", "cleanUp:null"]);

    const activation = nextActivation();
    emit({ id: "a" });
    await activation;
    log.length = 0;

    const cleanUp = nextCleanUp();
    emit(null);
    await cleanUp;
    expect(service.getState()).toEqual({ _tag: "SignedOut" });
    expect(log).toEqual(["signOutTransition", "deactivate", "cleanUp:a"]);
  });

  it("waits for Clerk's API to confirm a signed-out launch before cleaning up", async () => {
    const { service, log, nextActivation, nextCleanUp } = makeService();
    const { source, emit } = makeSource();
    service.attach(source);

    // Offline: an id-less client, the placeholder built from the session cookie,
    // or the placeholder Expo's empty resource cache loads.
    emit(null, "");
    emit(null, "client_init");
    emit(null, "client_DUMMY_ID");
    // Back online: the real client, before its session is selected.
    emit(null, "client_1", [{}]);
    expect(service.getState()).toEqual({ _tag: "Unobserved" });
    expect(log).toEqual([]);

    const cleanUp = nextCleanUp();
    emit(null);
    await cleanUp;
    expect(log).toEqual(["deactivate", "cleanUp:null"]);

    const activation = nextActivation();
    emit({ id: "a" });
    await activation;
    log.length = 0;
    const signOut = nextCleanUp();
    emit(null, "client_init");
    await signOut;
    expect(log).toEqual(["signOutTransition", "deactivate", "cleanUp:a"]);
  });

  it("never activates an account that signed out while it was activating", async () => {
    const { service, log, nextCleanUp, gate } = makeService();
    const { source, emit } = makeSource();
    service.attach(source);
    const prepared = gate("a");
    emit({ id: "a" });
    await prepared.started.promise;
    const cleanUp = nextCleanUp();
    emit(null);
    prepared.release.resolve();
    await cleanUp;

    expect(service.getState()).toEqual({ _tag: "SignedOut" });
    expect(log).toEqual(["prepare:a", "signOutTransition", "deactivate", "cleanUp:a"]);
  });

  it.each([
    ["the next emission for the same account", "emit"],
    ["a retry", "retry"],
  ] as const)("runs a rejected activation again on %s", async (_, trigger) => {
    const log: string[] = [];
    const states: CloudAccountState["_tag"][] = [];
    const failed = Promise.withResolvers<void>();
    const activated = Promise.withResolvers<void>();
    let attempts = 0;
    const service = createCloudAccountService<CloudAccountSource>({
      onStateChange: (state) => states.push(state._tag),
      deactivate: () => log.push("deactivate"),
      detach: () => log.push("detach"),
      cleanUp: async ({ accountId }) => {
        log.push(`cleanUp:${accountId}`);
      },
      prepare: async ({ accountId }) => {
        attempts += 1;
        log.push(`prepare:${accountId}`);
        if (attempts === 1) {
          // Queued before the rejection, so the service's catch runs before
          // the test's `await failed.promise` continuation.
          queueMicrotask(failed.resolve);
          throw new Error("restore failed");
        }
      },
      activate: ({ accountId, isAccountTransition }) => {
        log.push(`activate:${accountId}:${isAccountTransition}`);
        activated.resolve();
      },
    });
    const { source, emit } = makeSource();
    service.attach(source);
    emit(null);
    emit({ id: "a" });
    await failed.promise;
    expect(service.getState()).toMatchObject({ _tag: "Failed", accountId: "a" });

    if (trigger === "retry") service.retry();
    else emit({ id: "a" });
    await activated.promise;

    expect(service.getState()).toEqual({ _tag: "Active", accountId: "a" });
    expect(states).toEqual(["SignedOut", "Activating", "Failed", "Activating", "Active"]);
    expect(log).toEqual([
      "deactivate",
      "cleanUp:null",
      "prepare:a",
      "prepare:a",
      "activate:a:true",
    ]);
  });

  it("ignores a retry unless the activation failed", async () => {
    const { service, log, states, gate, nextActivation, nextCleanUp } = makeService();
    const { source, emit } = makeSource();
    service.retry();
    const detach = service.attach(source);
    const cleanUp = nextCleanUp();
    emit(null);
    service.retry();
    await cleanUp;
    const prepared = gate("a");
    const activation = nextActivation();
    emit({ id: "a" });
    service.retry();
    prepared.release.resolve();
    await activation;
    service.retry();
    detach();
    service.retry();

    expect(states).toEqual(["SignedOut", "Activating", "Active", "Unobserved"]);
    expect(log).toEqual(["deactivate", "cleanUp:null", "prepare:a", "activate:a:true", "detach"]);
  });

  it("releases credentials and stops observing when detached", async () => {
    const { service, log, nextActivation } = makeService();
    const { source, emit, isSubscribed } = makeSource();
    const detach = service.attach(source);
    const activation = nextActivation();
    emit({ id: "a" });
    await activation;

    detach();
    expect(isSubscribed()).toBe(false);
    expect(service.getState()).toEqual({ _tag: "Unobserved" });
    expect(log).toEqual(["prepare:a", "activate:a:false", "detach"]);
  });
});
