import {
  IdempotencyKey,
  RECORD_IDS_LIMIT,
  SharedRecordKind,
  UserControlCommand,
  type AccountOverview,
  type AccountQuery,
  type ImportGrant,
  type ImportGrantId,
  type RecordId,
  type SharedRecord,
} from "@cocode/contracts/sharedContext";
import { decodeRelayJwt } from "@cocode/shared/relayJwt";
import * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpClientError from "effect/http/HttpClientError";
import * as Schema from "effect/Schema";
import { Atom, AsyncResult, type AtomRegistry } from "effect/reactivity";
import { type ManagedRelaySession, managedRelaySessionAtom } from "./managedRelayState.ts";
import { ManagedRelayClient } from "./managedRelay.ts";
import { createRuntimeCommand } from "../state/runtime.ts";

export const DEFAULT_SHARED_CONTEXT_LIMIT_BYTES = 26_214_400;

export class SharedContextSessionError extends Schema.TaggedError<SharedContextSessionError>()(
  "SharedContextSessionError",
  {
    reason: Schema.Literals(["sign-in-required", "session-changed", "unexpected-response"]),
  },
) {
  override get message() {
    switch (this.reason) {
      case "sign-in-required":
        return "Sign in again to use shared context.";
      case "session-changed":
        return "Your account changed. Open shared context again.";
      case "unexpected-response":
        return "Shared context returned a different result. Refresh and try again.";
      default: {
        const unhandled: never = this.reason;
        return unhandled;
      }
    }
  }
}

const requireCurrent = (registry: AtomRegistry.AtomRegistry, session: ManagedRelaySession) =>
  registry.get(managedRelaySessionAtom) === session
    ? Effect.void
    : Effect.fail(new SharedContextSessionError({ reason: "session-changed" }));

const userToken = Effect.fn("SharedContextAccount.userToken")(function* (
  registry: AtomRegistry.AtomRegistry,
  session: ManagedRelaySession,
) {
  yield* requireCurrent(registry, session);
  const token = yield* session.readClerkToken();
  if (token === null) return yield* new SharedContextSessionError({ reason: "sign-in-required" });
  const claims = yield* decodeRelayJwt(token).pipe(
    Effect.mapError(() => new SharedContextSessionError({ reason: "sign-in-required" })),
  );
  if (
    claims.sub !== session.accountId ||
    claims.role !== "authenticated" ||
    (claims.aud !== "authenticated" &&
      !(Array.isArray(claims.aud) && claims.aud.includes("authenticated")))
  )
    return yield* new SharedContextSessionError({ reason: "sign-in-required" });
  yield* requireCurrent(registry, session);
  return token;
});

export const querySharedContextAccount = Effect.fn("SharedContextAccount.query")(function* (
  registry: AtomRegistry.AtomRegistry,
  session: ManagedRelaySession,
  query: AccountQuery,
) {
  const relay = yield* ManagedRelayClient;
  const userAccessToken = yield* userToken(registry, session);
  const result = yield* relay.sharedContextQuery({ userAccessToken, query });
  yield* requireCurrent(registry, session);
  if (result._tag === "overview" && result.overview.accountId !== session.accountId)
    return yield* new SharedContextSessionError({ reason: "unexpected-response" });
  return result;
});

const contestedOffPage = (page: ReadonlyArray<SharedRecord>): ReadonlyArray<RecordId> => {
  const onPage = new Set(page.map((record) => record.recordId));
  return [
    ...new Set(
      page.flatMap(({ body }) =>
        body._tag === "review-item" && body.contests !== null && !onPage.has(body.contests.recordId)
          ? [body.contests.recordId]
          : [],
      ),
    ),
  ];
};

const RELAY_UNDECODABLE_PAYLOAD_STATUS = 400;

export type ContestedRecords =
  | { readonly kind: "loaded"; readonly records: ReadonlyArray<SharedRecord> }
  | { readonly kind: "failed" };

const NO_CONTESTED_RECORDS: ContestedRecords = { kind: "loaded", records: [] };

const queryContestedRecords = Effect.fn("SharedContextAccount.contestedRecords")(function* (
  registry: AtomRegistry.AtomRegistry,
  session: ManagedRelaySession,
  page: ReadonlyArray<SharedRecord>,
) {
  const recordIds = contestedOffPage(page);
  if (recordIds.length === 0) return NO_CONTESTED_RECORDS;
  return yield* querySharedContextAccount(registry, session, {
    _tag: "record-ids",
    recordIds,
  }).pipe(
    Effect.flatMap((result) =>
      result._tag === "records"
        ? Effect.succeed<ContestedRecords>({ kind: "loaded", records: result.records })
        : Effect.fail(new SharedContextSessionError({ reason: "unexpected-response" })),
    ),
    Effect.catchIf(
      (error) =>
        error._tag === "ManagedRelaySharedContextError" &&
        HttpClientError.isHttpClientError(error.cause) &&
        error.cause.response?.status === RELAY_UNDECODABLE_PAYLOAD_STATUS,
      () => Effect.succeed(NO_CONTESTED_RECORDS),
    ),
    Effect.orElseSucceed((): ContestedRecords => ({ kind: "failed" })),
  );
});

const controlSharedContextAccount = Effect.fn("SharedContextAccount.control")(function* (
  registry: AtomRegistry.AtomRegistry,
  input: {
    readonly session: ManagedRelaySession;
    readonly command: UserControlCommand;
    readonly idempotencyKey: IdempotencyKey;
  },
) {
  const relay = yield* ManagedRelayClient;
  const userAccessToken = yield* userToken(registry, input.session);
  const receipt = yield* relay.sharedContextControl({
    userAccessToken,
    command: input.command,
    idempotencyKey: input.idempotencyKey,
  });
  yield* requireCurrent(registry, input.session);
  if (receipt.actor !== input.session.accountId)
    return yield* new SharedContextSessionError({ reason: "unexpected-response" });
  return receipt;
});

export interface SharedContextAccountData {
  readonly overview: AccountOverview;
  readonly records: ReadonlyArray<SharedRecord>;
  readonly nextRecords: RecordId | null;
  readonly contestedRecords: ContestedRecords;
  readonly importGrants: ReadonlyArray<ImportGrant>;
  readonly nextImportGrants: ImportGrantId | null;
}

interface SharedContextSessionView {
  readonly session: ManagedRelaySession;
  readonly sessionKey: string;
  readonly pending: boolean;
}

interface RecordsRequest {
  readonly kinds: ReadonlyArray<SharedRecordKind>;
  readonly after: RecordId | null;
}

interface LoadedOverview {
  readonly overview: AccountOverview;
  readonly checkedAt: DateTime.Utc;
}

interface LoadedRecords {
  readonly overview: AccountOverview;
  readonly request: RecordsRequest;
  readonly records: ReadonlyArray<SharedRecord>;
  readonly next: RecordId | null;
  readonly contested: ContestedRecords;
}

interface LoadedImports {
  readonly after: ImportGrantId | null;
  readonly grants: ReadonlyArray<ImportGrant>;
  readonly next: ImportGrantId | null;
}

const settledAccount = (
  result: AsyncResult.AsyncResult<LoadedOverview | null, unknown>,
): LoadedOverview | null =>
  AsyncResult.isSuccess(result) && !result.waiting ? result.value : null;

export type ListState =
  | { readonly kind: "loaded" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly message: string };

export interface AccountLists {
  readonly records: ListState;
  readonly imports: ListState;
}

const LOADED: ListState = { kind: "loaded" };

const failureMessage = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : "Could not load shared context. Try again.";
};

const currentFailure = (result: AsyncResult.AsyncResult<unknown, unknown>) =>
  AsyncResult.isFailure(result) ? failureMessage(result.cause) : null;

const settledFailure = (result: AsyncResult.AsyncResult<unknown, unknown>) =>
  result.waiting ? null : currentFailure(result);

const unloadedList = (
  list: AsyncResult.AsyncResult<unknown, unknown>,
  account: AsyncResult.AsyncResult<unknown, unknown>,
): ListState => {
  const message = settledFailure(list) ?? settledFailure(account);
  return message === null ? { kind: "loading" } : { kind: "failed", message };
};

interface LoadedAccount {
  readonly data: SharedContextAccountData;
  readonly recordKinds: ReadonlyArray<SharedRecordKind>;
  readonly recordsAfter: RecordId | null;
  readonly importsAfter: ImportGrantId | null;
  readonly checkedAt: DateTime.Utc;
  readonly lists: AccountLists;
}

interface Refresh {
  readonly refreshing: boolean;
  readonly refreshError: string | null;
}

const sameReviewCount = (listed: AccountOverview, last: AccountOverview) =>
  listed.reviewItems === last.reviewItems && listed.planProposals === last.planProposals;

interface SessionLists {
  readonly records: AsyncResult.AsyncResult<LoadedRecords, unknown>;
  readonly lastRecords: LoadedRecords | undefined;
  readonly request: RecordsRequest;
  readonly imports: AsyncResult.AsyncResult<LoadedImports, unknown>;
  readonly lastImports: LoadedImports | undefined;
  readonly importsAfter: ImportGrantId | null;
}

function readyPage(
  overview: LoadedOverview,
  account: AsyncResult.AsyncResult<LoadedOverview | null, unknown>,
  lists: SessionLists,
): LoadedAccount & Refresh {
  const shownRecords =
    lists.lastRecords !== undefined &&
    sameReviewCount(lists.lastRecords.overview, overview.overview)
      ? lists.lastRecords
      : undefined;
  const shownImports = lists.lastImports;
  const records = shownRecords ?? {
    request: lists.request,
    records: [],
    next: null,
    contested: NO_CONTESTED_RECORDS,
  };
  const imports = shownImports ?? { after: lists.importsAfter, grants: [], next: null };
  return {
    data: {
      overview: overview.overview,
      records: records.records,
      nextRecords: records.next,
      contestedRecords: records.contested,
      importGrants: imports.grants,
      nextImportGrants: imports.next,
    },
    recordKinds: records.request.kinds,
    recordsAfter: records.request.after,
    importsAfter: imports.after,
    checkedAt: overview.checkedAt,
    lists: {
      records: shownRecords === undefined ? unloadedList(lists.records, account) : LOADED,
      imports: shownImports === undefined ? unloadedList(lists.imports, account) : LOADED,
    },
    refreshing:
      account.waiting ||
      (AsyncResult.isSuccess(account) &&
        ((shownRecords !== undefined && lists.records.waiting) ||
          (shownImports !== undefined && lists.imports.waiting))),
    refreshError:
      currentFailure(account) ??
      (shownRecords === undefined ? null : currentFailure(lists.records)) ??
      (shownImports === undefined ? null : currentFailure(lists.imports)),
  };
}

export type SharedContextAccountView =
  | { readonly kind: "signed-out" }
  | (SharedContextSessionView & { readonly kind: "loading" })
  | (SharedContextSessionView & {
      readonly kind: "failed";
      readonly message: string;
      readonly retrying: boolean;
    })
  | (SharedContextSessionView & { readonly kind: "disabled" })
  | (SharedContextSessionView & LoadedAccount & Refresh & { readonly kind: "ready" });

const encodeCommand = Schema.encodeSync(Schema.fromJsonString(UserControlCommand));
const decodeRequestId = Schema.decodeSync(IdempotencyKey);

export function createSharedContextAccountManager(
  runtime: Atom.AtomRuntime<ManagedRelayClient | SecureRandom.SecureRandom>,
) {
  const sessionKeys = new WeakMap<ManagedRelaySession, string>();
  const lastOverviews = new WeakMap<ManagedRelaySession, LoadedOverview>();
  const lastRecords = new WeakMap<ManagedRelaySession, LoadedRecords>();
  const lastImports = new WeakMap<ManagedRelaySession, LoadedImports>();
  const pendingRequests = new WeakMap<ManagedRelaySession, Map<string, IdempotencyKey>>();
  let sequence = 0;
  const sessionKey = (session: ManagedRelaySession) => {
    const existing = sessionKeys.get(session);
    if (existing !== undefined) return existing;
    const key = `shared-context-session-${++sequence}`;
    sessionKeys.set(session, key);
    return key;
  };
  const pendingAtom = Atom.family((_session: ManagedRelaySession) => Atom.make(0));
  const recordsRequestAtom = Atom.family((_session: ManagedRelaySession) =>
    Atom.make<RecordsRequest>({ kinds: SharedRecordKind.literals, after: null }),
  );
  const importsAfterAtom = Atom.family((_session: ManagedRelaySession) =>
    Atom.make<ImportGrantId | null>(null),
  );
  const overviewAtom = Atom.family((session: ManagedRelaySession) =>
    runtime
      .atom((get) => {
        get(managedRelaySessionAtom);
        return Effect.gen(function* () {
          const result = yield* querySharedContextAccount(get.registry, session, {
            _tag: "overview",
          });
          if (result._tag === "not-enabled") {
            lastOverviews.delete(session);
            lastRecords.delete(session);
            lastImports.delete(session);
            return null;
          }
          if (result._tag !== "overview")
            return yield* new SharedContextSessionError({ reason: "unexpected-response" });
          const loaded = {
            overview: result.overview,
            checkedAt: yield* DateTime.now,
          } satisfies LoadedOverview;
          lastOverviews.set(session, loaded);
          return loaded;
        });
      })
      .pipe(Atom.setIdleTTL(0)),
  );
  const currentOverviewAtom = Atom.make((get) => {
    const session = get(managedRelaySessionAtom);
    return session === null ? null : get(overviewAtom(session));
  });
  const recordsAtom = Atom.family((session: ManagedRelaySession) =>
    runtime
      .atom((get) => {
        const account = settledAccount(get(overviewAtom(session)));
        const request = get(recordsRequestAtom(session));
        return Effect.gen(function* () {
          if (account === null) return yield* Effect.never;
          const result = yield* querySharedContextAccount(get.registry, session, {
            _tag: "records",
            sharedProjectId: null,
            kinds: request.kinds,
            after: request.after,
            limit: RECORD_IDS_LIMIT,
          });
          if (result._tag !== "records")
            return yield* new SharedContextSessionError({ reason: "unexpected-response" });
          const loaded = {
            overview: account.overview,
            request,
            records: result.records,
            next: result.next,
            contested: yield* queryContestedRecords(get.registry, session, result.records),
          } satisfies LoadedRecords;
          lastRecords.set(session, loaded);
          return loaded;
        });
      })
      .pipe(Atom.setIdleTTL(0)),
  );
  const importsAtom = Atom.family((session: ManagedRelaySession) =>
    runtime
      .atom((get) => {
        const account = settledAccount(get(overviewAtom(session)));
        const after = get(importsAfterAtom(session));
        return Effect.gen(function* () {
          if (account === null) return yield* Effect.never;
          const result = yield* querySharedContextAccount(get.registry, session, {
            _tag: "import-grants",
            environmentId: null,
            after,
            limit: 50,
          });
          if (result._tag !== "import-grants")
            return yield* new SharedContextSessionError({ reason: "unexpected-response" });
          const loaded = {
            after,
            grants: result.grants,
            next: result.next,
          } satisfies LoadedImports;
          lastImports.set(session, loaded);
          return loaded;
        });
      })
      .pipe(Atom.setIdleTTL(0)),
  );
  const viewAtom = Atom.make((get): SharedContextAccountView => {
    const session = get(managedRelaySessionAtom);
    if (session === null) return { kind: "signed-out" };
    const base = {
      session,
      sessionKey: sessionKey(session),
      pending: get(pendingAtom(session)) > 0,
    };
    const account = get(overviewAtom(session));
    if (account._tag === "Success" && account.value === null) return { ...base, kind: "disabled" };
    const lists: SessionLists = {
      records: get(recordsAtom(session)),
      lastRecords: lastRecords.get(session),
      request: get(recordsRequestAtom(session)),
      imports: get(importsAtom(session)),
      lastImports: lastImports.get(session),
      importsAfter: get(importsAfterAtom(session)),
    };
    const overview = lastOverviews.get(session);
    if (overview !== undefined)
      return { ...base, ...readyPage(overview, account, lists), kind: "ready" };
    return AsyncResult.isFailure(account)
      ? {
          ...base,
          kind: "failed",
          message: failureMessage(account.cause),
          retrying: account.waiting,
        }
      : { ...base, kind: "loading" };
  });
  const control = createRuntimeCommand(runtime, {
    label: "shared-context:account-control",
    concurrency: {
      mode: "serial",
      key: (input: {
        readonly session: ManagedRelaySession;
        readonly command: UserControlCommand;
      }) => sessionKey(input.session),
    },
    execute: Effect.fn("SharedContextAccount.submit")(function* (input, registry) {
      yield* requireCurrent(registry, input.session);
      const key = encodeCommand(input.command);
      const requests = pendingRequests.get(input.session) ?? new Map<string, IdempotencyKey>();
      pendingRequests.set(input.session, requests);
      let idempotencyKey = requests.get(key);
      if (idempotencyKey === undefined) {
        const random = yield* SecureRandom.SecureRandom;
        idempotencyKey = decodeRequestId(yield* random.uuidV4());
        requests.set(key, idempotencyKey);
      }
      const busy = pendingAtom(input.session);
      registry.set(busy, registry.get(busy) + 1);
      return yield* controlSharedContextAccount(registry, { ...input, idempotencyKey }).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            requests.delete(key);
            registry.refresh(overviewAtom(input.session));
          }),
        ),
        Effect.onExit(() =>
          Effect.sync(() => registry.set(busy, Math.max(0, registry.get(busy) - 1))),
        ),
      );
    }),
  });
  const query = createRuntimeCommand(runtime, {
    label: "shared-context:account-query",
    execute: (
      input: { readonly session: ManagedRelaySession; readonly query: AccountQuery },
      registry,
    ) => querySharedContextAccount(registry, input.session, input.query),
  });
  const reloadFailedOverview = (
    registry: AtomRegistry.AtomRegistry,
    session: ManagedRelaySession,
  ) => {
    const account = registry.get(overviewAtom(session));
    if (AsyncResult.isFailure(account) && !account.waiting) registry.refresh(overviewAtom(session));
  };
  return {
    viewAtom,
    currentOverviewAtom,
    control,
    query,
    refresh(registry: AtomRegistry.AtomRegistry) {
      const session = registry.get(managedRelaySessionAtom);
      if (session !== null) registry.refresh(overviewAtom(session));
    },
    importsPage(
      registry: AtomRegistry.AtomRegistry,
      session: ManagedRelaySession,
      after: ImportGrantId | null,
    ) {
      if (registry.get(managedRelaySessionAtom) !== session) return;
      reloadFailedOverview(registry, session);
      registry.set(importsAfterAtom(session), after);
    },
    recordsPage(
      registry: AtomRegistry.AtomRegistry,
      session: ManagedRelaySession,
      after: RecordId | null,
    ) {
      if (registry.get(managedRelaySessionAtom) !== session) return;
      reloadFailedOverview(registry, session);
      registry.update(recordsRequestAtom(session), (request) => ({ ...request, after }));
    },
    filterRecords(
      registry: AtomRegistry.AtomRegistry,
      session: ManagedRelaySession,
      kinds: ReadonlyArray<SharedRecordKind>,
    ) {
      if (registry.get(managedRelaySessionAtom) !== session) return;
      reloadFailedOverview(registry, session);
      registry.set(recordsRequestAtom(session), { kinds, after: null });
    },
  };
}

export type SharedContextAccountManager = ReturnType<typeof createSharedContextAccountManager>;
