// oxlint-disable-next-line effecttsgo/node-builtin-import -- client-runtime tests do not depend on @effect/platform-node.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- client-runtime tests do not depend on @effect/platform-node.
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@cocode/contracts/baseSchemas";
import {
  AccountId,
  AccountOverview,
  AccountQueryResult,
  BATCH_CONTROL_ITEM_LIMIT,
  ControlReceipt,
  ControlRequest,
  ControlRequestId,
  DayDreamReadiness,
  ExposureGrant,
  ImportGrant,
  ImportGrantId,
  RecordId,
  SharedRecord,
  SharedProjectId,
  SharedRecordKind,
  Suppression,
  type ExposureTarget,
} from "@cocode/contracts/sharedContext";
import {
  SharedContextLocalDeletionResult,
  SharedContextStatusResult,
  type PartitionHoldReason,
} from "@cocode/contracts/sharedContextRpc";
import { describe, expect, it, vi } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { scheduleTimeZoneLabel } from "../scheduledTaskTimeZone.ts";
import { createManagedRelaySession } from "./managedRelayState.ts";
import type { EnvironmentAccess } from "./sharedContextFlow.ts";
import { buildControl, previewResult } from "./sharedContextPanel.ts";
import * as Batch from "./sharedContextBatch.ts";
import * as Page from "./sharedContextPage.ts";
import type {
  ContestedRecords,
  SharedContextAccountData,
  SharedContextAccountOverview,
  SharedContextAccountView,
} from "./sharedContextState.ts";

const decodeOverview = Schema.decodeSync(AccountOverview);
const decodeRecord = Schema.decodeSync(SharedRecord);
const decodeSuppression = Schema.decodeSync(Suppression);
const decodeControlRequest = Schema.decodeSync(ControlRequest);
const decodeReceipt = Schema.decodeSync(ControlReceipt);
const encodeRecord = Schema.encodeSync(SharedRecord);
const decodeRequest = Schema.decodeSync(ControlRequest);
const decodeGrant = Schema.decodeSync(ImportGrant);
const decodeExposure = Schema.decodeSync(ExposureGrant);
const decodeStatus = Schema.decodeSync(SharedContextStatusResult);
const decodeLocalDeletion = Schema.decodeSync(SharedContextLocalDeletionResult);
const decodeEnvironmentId = Schema.decodeSync(EnvironmentId);
const decodeProjectId = Schema.decodeSync(ProjectId);
const decodeThreadId = Schema.decodeSync(ThreadId);
const decodeAccountId = Schema.decodeSync(AccountId);
const checked = (
  dayDream?: typeof DayDreamReadiness.Encoded,
  patch: Partial<typeof SharedContextStatusResult.Encoded> = {},
) =>
  decodeStatus({
    projectId: "checkout-a",
    localProjects: [],
    distillOffers: [],
    ...(dayDream === undefined ? {} : { dayDream }),
    availability: {
      kind: "active",
      accountId: "account-a",
      mode: "current",
      lastSyncedRevision: 42,
    },
    link: { kind: "unlinked" },
    uploads: { pending: 0, rejected: 0, held: [] },
    ...patch,
  });

const macbook = EnvironmentId.make("env-a");
const meulyn = EnvironmentId.make("env-b");
const checkout = ProjectId.make("checkout-a");
const baseOverview = {
  accountId: "account-a",
  revision: 42,
  controls: {
    capturePaused: false,
    captureChangedAt: 1,
    routine: {
      enabled: false,
      schedule: { localTime: "03:00", timeZone: "Europe/London" },
      profile: null,
      changedAt: 1,
    },
    exposures: [],
    providerRoots: [],
  },
  sharedProjects: [{ sharedProjectId: "project-a", name: "CoCode", changedAt: 1 }],
  links: [],
  environments: [{ environmentId: "env-a", state: "bound", lastSyncedRevision: 42 }],
  runs: [],
  deletions: [],
  suppressions: [],
  pendingRequests: [],
  reviewItems: 0,
  usage: { storedBytes: 1_048_576, limitBytes: 26_214_400, state: "ok" },
} satisfies typeof AccountOverview.Encoded;
type OverviewInput = typeof AccountOverview.Encoded;
type UsageState = OverviewInput["usage"]["state"];

const account = (
  overview: Partial<OverviewInput> = {},
  records: ReadonlyArray<SharedRecord> = [],
): SharedContextAccountData => ({
  overview: decodeOverview({ ...baseOverview, ...overview }),
  records,
  nextRecords: null,
  contestedRecords: { kind: "loaded", records: [] },
  importGrants: [],
  nextImportGrants: null,
});

const dayDreamRun = (
  runId: string,
  state: OverviewInput["runs"][number]["state"],
  patch: Partial<OverviewInput["runs"][number]> = {},
): OverviewInput["runs"][number] => ({
  runId,
  purpose: "day-dream",
  dueKey: "Europe/London:2026-11-09",
  state,
  inputCount: 12,
  joinedRequests: 0,
  ...patch,
});

type PassInput = NonNullable<OverviewInput["passes"]>[number];
const dayDreamPass = (
  passId: string,
  state: PassInput["state"],
  patch: Partial<PassInput> = {},
): PassInput => ({
  passId,
  purpose: "day-dream",
  dueKey: "Europe/London:2026-11-14",
  state,
  requestedAt: "2026-11-14T02:00:00.000Z",
  total: 40,
  outcomes: { processed: 12, failed: 1, ineligible: 3, cancelled: 0 },
  batches: 3,
  joinedRequests: 0,
  ...patch,
});
const decodeQueryResult = Schema.decodeSync(AccountQueryResult);

const place = (
  environmentId: EnvironmentId,
  name: string,
  access: "offline" | "no-settings-access" | "settings-access" = "settings-access",
): EnvironmentAccess => ({
  environmentId,
  name,
  connected: access !== "offline",
  canWriteSettings: access === "settings-access",
  canReadFiles: true,
});

const context = (patch: Partial<Page.PageContext> = {}): Page.PageContext => ({
  environments: [place(macbook, "MacBook Pro")],
  projects: [{ environmentId: macbook, localProjectId: checkout, name: "cocode" }],
  destination: (target) =>
    target._tag === "thread" && target.threadId === "thread-a"
      ? { target, title: "Fix relay 1102", localProjectId: checkout }
      : null,
  checks: new Map(),
  checkTimes: {
    overviewLoadedAt: DateTime.makeUnsafe("2026-11-14T10:00:00.000Z"),
    checkedAt: new Map(),
  },
  failed: new Map(),
  formatTime: DateTime.formatIso,
  ...patch,
});

const link = (
  localProjectId: string,
  state: "active" | "replaced" | "unlinked",
  captureEnabled = true,
  environmentId = "env-a",
) => ({
  environmentId,
  localProjectId,
  sharedProjectId: "project-a",
  generation: 2,
  state,
  captureEnabled,
  captureChangedAt: 1,
});

const reviewItem = (recordId: string, candidate: string) =>
  decodeRecord({
    recordId,
    revision: 1,
    changedAt: 1,
    author: { _tag: "routine", runId: "run-a", claimEpoch: 1 },
    body: {
      _tag: "review-item",
      reason: "uncertain-conflict",
      scope: { _tag: "personal" },
      candidate,
      sources: [],
      contests: null,
    },
  });

const activeRoot = {
  rootId: "root-a",
  environmentId: "env-a",
  kind: "claude",
  canonicalPath: "/Users/alex/.claude",
  originLabel: "Claude home",
  layout: "home",
  state: "active",
} as const;

const request = (command: typeof ControlRequest.Encoded.command, requestId = "request-a") =>
  decodeRequest({
    requestId,
    proposer: { _tag: "thread-agent", threadId: "thread-a", driver: "claudeAgent" },
    environmentId: "env-a",
    command,
    state: "pending",
    changedAt: 1,
  });

const runOutcomesHeading = (data: SharedContextAccountData) => {
  const [run] = data.overview.runs;
  if (run === undefined) throw new Error("No day dream run");
  return previewResult({ _tag: "run", run }, data).text.split("\n")[0];
};

const listsLoaded = { records: { kind: "loaded" }, imports: { kind: "loaded" } } as const;
const firstPages: Page.PageLists = { recordsAfter: null, importsAfter: null, lists: listsLoaded };
const laterPages: Page.PageLists = {
  recordsAfter: RecordId.make("record-0"),
  importsAfter: ImportGrantId.make("grant-0"),
  lists: listsLoaded,
};

const session = createManagedRelaySession({
  accountId: "account-a",
  readClerkToken: async () => null,
});

const relinkSteps =
  'Link it again in CoCode Connect: Settings → Sharing & access on its desktop app, or run "cocode connect link" on a command-line host.';

const relayReadAt = "2026-11-14T10:30:00.000Z";
const clock = (at: DateTime.Utc) => DateTime.formatIso(at).slice(11, 16);
const receivedAtHead = { revision: 42, receivedAt: "2026-11-14T10:26:00.000Z" };
const activeCheck = (
  mode: "snapshot-needed" | "reconciling" | "current" | "relay-unreachable",
  lastSyncedRevision: number | null,
  accountId = "account-a",
) =>
  checked(undefined, {
    availability: { kind: "active", accountId, mode, lastSyncedRevision },
  });

interface SyncInput {
  readonly binding?: Partial<OverviewInput["environments"][number]>;
  readonly readAt?: string | null;
  readonly loadedAt?: string;
  readonly check?: SharedContextStatusResult;
  readonly checkedAt?: string;
}

const environmentRow = ({
  binding,
  readAt = relayReadAt,
  loadedAt = relayReadAt,
  check,
  checkedAt,
}: SyncInput) =>
  Page.buildPage(
    account({
      ...(readAt === null ? {} : { readAt }),
      environments: [
        { environmentId: "env-a", state: "bound", lastSyncedRevision: null, ...binding },
      ],
    }),
    context({
      checks: check === undefined ? new Map() : new Map([[macbook, check]]),
      ...(checkedAt === undefined
        ? {}
        : {
            checkTimes: {
              overviewLoadedAt: DateTime.makeUnsafe(loadedAt),
              checkedAt: new Map([[macbook, DateTime.makeUnsafe(checkedAt)]]),
            },
          }),
    }),
    "memories",
    firstPages,
  ).environments.rows[0];

const environmentSync = (input: SyncInput) => {
  const row = environmentRow(input);
  return {
    kind: row?.sync.kind,
    reason: row?.sync.kind === "held" ? row.sync.reason : null,
    detail: row?.detail,
  };
};

describe("shared context page model", () => {
  it("D5 gives both clients one job order of titled sections", () => {
    const page = Page.buildPage(account(), context(), "memories", firstPages);
    expect(Page.SECTION_ORDER.map((key) => page[key].title)).toEqual([
      "Shared context",
      "Needs your review",
      "Memories and plans",
      "Shared projects",
      "Where context goes",
      "Imports",
      "Day dream",
      "Environments",
      "History and deletion",
    ]);
  });

  it("[control:sc-state-view-titles] SCP-STATE-1, SCP-STATE-2 and SCP-STATE-4 give each view kind its own title, keep a refresh on the ready page and say when it last checked the account", () => {
    const base = { session, sessionKey: "session-a", pending: false };
    const ready: Extract<SharedContextAccountView, { readonly kind: "ready" }> = {
      ...base,
      kind: "ready",
      data: account(),
      recordKinds: [],
      ...firstPages,
      checkedAt: DateTime.makeUnsafe("2026-06-20T00:00:00.000Z"),
      refreshing: false,
      refreshError: null,
    };
    const refreshing = { ...ready, refreshing: true };
    const views: ReadonlyArray<SharedContextAccountView> = [
      { kind: "signed-out" },
      { ...base, kind: "loading" },
      { ...base, kind: "failed", message: "The relay is unreachable.", retrying: false },
      { ...base, kind: "disabled" },
      ready,
      refreshing,
    ];
    const states = views.map((view) => Page.describeView(view, true));
    expect(states.map((state) => state.kind)).toEqual([
      "signed-out",
      "loading",
      "failed",
      "disabled",
      "ready",
      "refreshing",
    ]);
    expect(new Set(states.map((state) => state.title)).size).toBe(6);
    expect(states[2]).toMatchObject({ detail: "The relay is unreachable.", retry: "Try again" });
    expect(states[0]).toMatchObject({ signInBlocked: null });
    expect(Page.describeView({ kind: "signed-out" }, false)).toMatchObject({
      signInBlocked: "Shared context is unavailable because account services are not configured.",
    });
    expect([ready, refreshing].map((view) => Page.checkedStatus(view, DateTime.formatIso))).toEqual(
      ["Checked 2026-06-20T00:00:00.000Z", "Refreshing shared context…"],
    );
  });

  it("[control:sc-state-distinct-labels] SCP-STATE-3 labels each capture, link and deletion state in words, not only by tone", () => {
    const data = account({
      controls: { ...baseOverview.controls, capturePaused: true },
      links: [
        link("checkout-a", "active", true),
        link("checkout-off", "active", false),
        link("checkout-replaced", "replaced"),
        link("checkout-unlinked", "unlinked"),
      ],
      deletions: (["accepted", "active-store-removed", "cleanup-pending", "purged"] as const).map(
        (state, index) => ({
          deletionId: `deletion-${index}`,
          scope: { _tag: "account-archive" },
          state,
          changedAt: 1,
        }),
      ),
    });
    const page = Page.buildPage(data, context(), "memories", firstPages);
    expect(page.summary.capture.status.label).toBe("Paused");
    expect(page.summary.coverage).toMatchObject({ kind: "paused", label: "Capture paused" });
    expect(
      Page.buildPage(
        account({ links: [link("checkout-a", "active")] }),
        context(),
        "memories",
        firstPages,
      ).summary.capture.status.label,
    ).toBe("Allowed");
    expect(page.projects.rows[0]?.links.map((row) => row.status.label)).toEqual([
      "Paused for the whole account",
      "Capture off",
      "Replaced by a newer link",
      "Unlinked",
    ]);
    const resume = page.projects.rows[0]?.links[1];
    expect(resume?.state === "active" ? resume.capture.intent : null).toMatchObject({
      confirmation:
        "Turn on capture for Unknown project on MacBook Pro? Capture is paused for the whole account, so it starts only after you resume it. Capture uploads conversation and tool output from linked checkouts to your private archive. It masks credentials that it detects, but it can miss some secrets.",
    });
    const relink = Page.buildPage(
      account({
        environments: [
          { environmentId: "env-a", state: "relink-required", lastSyncedRevision: 42 },
        ],
        links: [link("checkout-a", "active", true)],
      }),
      context(),
      "memories",
      firstPages,
    ).projects.rows[0]?.links[0];
    expect(relink).toMatchObject({
      status: { label: "Stopped · environment needs relink", tone: "warning" },
      detail: "MacBook Pro must be linked again before this checkout shares new work.",
    });
    const stoppedLink = (environments: OverviewInput["environments"]) =>
      Page.buildPage(
        account({ environments, links: [link("checkout-a", "active", true)] }),
        context(),
        "memories",
        firstPages,
      ).projects.rows[0]?.links[0];
    expect([
      stoppedLink([{ environmentId: "env-a", state: "revoked", lastSyncedRevision: 42 }]),
      stoppedLink([]),
    ]).toMatchObject([
      {
        status: { label: "Stopped · environment no longer linked", tone: "warning" },
        detail:
          "MacBook Pro no longer shares with your account. Link it again in CoCode Connect to share from this checkout.",
      },
      {
        status: { label: "Stopped · environment not linked", tone: "neutral" },
        detail: "MacBook Pro is not linked to your account.",
      },
    ]);
    const coverage = (overview: Partial<OverviewInput>) =>
      Page.buildPage(account(overview), context(), "memories", firstPages).summary.coverage;
    const relinkEnvironment = { environmentId: "env-a", state: "relink-required" } as const;
    expect(
      coverage({
        environments: [
          { ...relinkEnvironment, lastSyncedRevision: 42 },
          { environmentId: "env-b", state: "bound", lastSyncedRevision: 42 },
        ],
        links: [link("checkout-a", "active"), link("checkout-b", "active", true, "env-b")],
        usage: { ...baseOverview.usage, state: "uploads-paused" },
      }),
    ).toMatchObject({
      kind: "capturing",
      label: "Capturing 1 linked checkout",
      tone: "warning",
      detail:
        "The archive is at its limit. New work waits on your environments until you raise the limit or delete history.",
      next: { kind: "form", label: "Change limit" },
    });
    expect(
      coverage({
        environments: [{ ...relinkEnvironment, lastSyncedRevision: 42 }],
        links: [link("checkout-a", "active")],
      }),
    ).toMatchObject({
      kind: "needs-relink",
      label: "Linked environments need a relink",
      tone: "warning",
      next: null,
    });
    expect(page.history.deletions.map((row) => row.status.label)).toEqual([
      "Deletion accepted",
      "Deleted",
      "Removed, cleanup pending",
      "Cleanup complete",
    ]);
    expect(page.history.summary).toBe("2 deletions in progress");
  });

  it("asks before capture starts on a checkout and says what it uploads and that masking can miss secrets", () => {
    const page = Page.buildPage(
      account({ links: [link("checkout-a", "active", true), link("checkout-b", "active", false)] }),
      context({
        projects: [
          { environmentId: macbook, localProjectId: checkout, name: "cocode" },
          { environmentId: macbook, localProjectId: ProjectId.make("checkout-b"), name: "relay" },
        ],
      }),
      "memories",
      firstPages,
    );
    const intents = page.projects.rows[0]?.links.flatMap((row) =>
      row.state === "active" ? [row.capture.intent] : [],
    );
    expect(intents).toEqual([
      {
        kind: "control",
        label: "Pause capture",
        command: {
          _tag: "set-capture",
          target: { _tag: "link", environmentId: "env-a", localProjectId: "checkout-a" },
          enabled: false,
        },
        destructive: false,
      },
      {
        kind: "control",
        label: "Turn on capture",
        command: {
          _tag: "set-capture",
          target: { _tag: "link", environmentId: "env-a", localProjectId: "checkout-b" },
          enabled: true,
        },
        confirmation:
          "Turn on capture for relay on MacBook Pro? Capture uploads conversation and tool output from linked checkouts to your private archive. It masks credentials that it detects, but it can miss some secrets.",
        destructive: false,
      },
    ]);
  });

  it.each([
    {
      access: "offline",
      blocked: "Connect to MacBook Pro from this device first.",
      connection: { label: "Not connected from this device", tone: "neutral" },
      targets: [],
    },
    {
      access: "no-settings-access",
      blocked: "Connect to MacBook Pro with settings access first.",
      connection: { label: "Connected without settings access", tone: "warning" },
      targets: [],
    },
    {
      access: "settings-access",
      blocked: null,
      connection: { label: "Connected", tone: "success" },
      targets: [
        {
          environmentId: macbook,
          name: "MacBook Pro",
          projectId: checkout,
          accountId: AccountId.make("account-a"),
        },
      ],
    },
  ] as const)(
    "[control:sc-offline-environment-gates] SCP-OFFLINE-1 keeps account controls and gates environment actions when access is $access",
    ({ access, blocked, connection, targets }) => {
      const data = account({
        controls: { ...baseOverview.controls, providerRoots: [activeRoot] },
        links: [link("checkout-a", "active")],
      });
      const page = Page.buildPage(
        data,
        context({ environments: [place(macbook, "MacBook Pro", access)] }),
        "memories",
        firstPages,
      );
      expect(page.projects.link?.kind).toBe("form");
      expect(page.imports.folders[0]?.revoke?.intent).toMatchObject({
        kind: "control",
        command: { _tag: "set-provider-root", enabled: false },
      });
      expect(page.imports.folders[0]?.review?.blocked).toBe(blocked);
      expect(page.environments.rows[0]?.check).toEqual(
        blocked === null
          ? { kind: "ready", label: "Check", name: "Check MacBook Pro", target: targets[0] }
          : { kind: "blocked", label: "Check", name: "Check MacBook Pro", reason: blocked },
      );
      expect(page.dayDream.checkModels.targets).toEqual(targets);
      expect(page.dayDream.checkModels.skipped).toEqual(
        blocked === null ? [] : [{ environmentId: macbook, reason: blocked }],
      );
      expect(page.environments.rows[0]?.connection).toEqual(connection);
      expect(page.projects.rows[0]?.links[0]).toMatchObject({
        status: { label: "Capture on" },
        detail: null,
      });
    },
  );

  it("offers only environments linked to the account in the link and folder forms and the destination chooser", () => {
    const lan = EnvironmentId.make("env-lan");
    const local = context({
      environments: [place(macbook, "MacBook Pro"), place(lan, "LAN box")],
      projects: [
        { environmentId: macbook, localProjectId: checkout, name: "cocode" },
        { environmentId: lan, localProjectId: ProjectId.make("checkout-lan"), name: "relay" },
      ],
    });
    const page = Page.buildPage(account(), local, "memories", firstPages);
    const linkForm = page.projects.link;
    const folderForm = page.imports.addFolder[0];
    if (linkForm?.kind !== "form" || folderForm?.kind !== "form")
      throw new Error("Expected the link and folder forms");
    expect(
      [linkForm, folderForm].map((form) =>
        form.form.fields[0]?.choices?.map((option) => option.label),
      ),
    ).toEqual([["cocode · MacBook Pro"], ["MacBook Pro"]]);
    const none = Page.buildPage(account({ environments: [] }), local, "memories", firstPages);
    expect([
      none.projects.link,
      none.projects.linkHint,
      none.imports.addFolder,
      none.imports.addFolderHint,
    ]).toEqual([
      null,
      "Link an environment to your account first.",
      [],
      "Link an environment to your account first.",
    ]);
    const thread = (environmentId: EnvironmentId, threadId: string) => ({
      target: { _tag: "thread", environmentId, threadId: ThreadId.make(threadId) } as const,
      title: threadId,
      localProjectId: checkout,
    });
    expect(
      Page.chooseDestinations({
        candidates: [thread(macbook, "on-macbook"), thread(lan, "on-lan")],
        environments: local.environments,
        accountEnvironments: account().overview.environments,
        exposures: [],
        links: [],
        query: "",
        cap: 50,
      }).groups.map((group) => group.options.map((option) => option.label)),
    ).toEqual([["on-macbook"]]);
  });

  it("names the missing project link before Review files can open a dead end", () => {
    const data = account({ controls: { ...baseOverview.controls, providerRoots: [activeRoot] } });
    expect(
      Page.buildPage(data, context(), "memories", firstPages).imports.folders[0]?.review?.blocked,
    ).toBe("Link a project on MacBook Pro before you import.");
  });

  it("[control:sc-offline-unknown-names] SCP-OFFLINE-2 names unpaired environments and unknown destinations in words, never by a raw key", () => {
    const stranger = EnvironmentId.make("706cc00b-f069-4a5e-9f0e-1c2d3e4f5a6b");
    const data = account({
      environments: [
        { environmentId: meulyn, state: "bound", lastSyncedRevision: 42 },
        { environmentId: stranger, state: "bound", lastSyncedRevision: null },
      ],
      links: [link("checkout-x", "active", true, stranger)],
      controls: {
        ...baseOverview.controls,
        exposures: ["thread-unknown", "thread-blank"].map((threadId) => ({
          target: { _tag: "thread", environmentId: "env-b", threadId },
          enabled: true,
          changedAt: 1,
        })),
      },
      pendingRequests: [
        {
          requestId: "request-a",
          proposer: { _tag: "routine", runId: "run-a" },
          environmentId: stranger,
          command: { _tag: "request-run-now", purpose: "day-dream" },
          state: "pending",
          changedAt: 1,
        },
      ],
    });
    const page = Page.buildPage(
      data,
      context({
        environments: [place(meulyn, "meulyn", "offline")],
        projects: [],
        destination: (target) =>
          target._tag === "thread" && target.threadId === "thread-blank"
            ? { target, title: " ", localProjectId: null }
            : null,
      }),
      "memories",
      firstPages,
    );
    expect(page.environments.rows.map((row) => row.name)).toEqual([
      "meulyn",
      "Unknown environment · 706cc00b",
    ]);
    expect(page.projects.rows[0]?.links[0]).toMatchObject({
      checkout: "Project (not connected)",
      environment: "Unknown environment · 706cc00b",
    });
    expect(page.attention.requests[0]?.proposer).toBe(
      "Requested by day dream on Unknown environment · 706cc00b",
    );
    expect(page.destinations.rows.map((row) => row.sharing.name)).toEqual([
      "Sharing for “Thread (not connected)” on meulyn",
      "Sharing for “Untitled thread” on meulyn",
    ]);
    expect(
      Page.buildPage(
        data,
        context({ environments: [place(meulyn, "meulyn")], projects: [] }),
        "memories",
        firstPages,
      ).destinations.rows[0]?.label,
    ).toBe("Unknown thread");
  });

  it.each([
    {
      kind: "delete-scope",
      command: {
        _tag: "delete-scope",
        scope: { _tag: "account-archive" },
        previewDigest: "a".repeat(64),
      },
      query: { _tag: "deletion-preview", scope: { _tag: "account-archive" } },
      description:
        "Delete shared history: Account archive. Review the current deletion scope and affected records before you approve.",
    },
    {
      kind: "forget-memory",
      command: {
        _tag: "forget-memory",
        record: { recordId: "memory-a", revision: 1 },
        previewDigest: "a".repeat(64),
      },
      query: { _tag: "forget-preview", record: { recordId: "memory-a", revision: 1 } },
      description:
        "Forget a memory. Review the memory and what else it affects before you approve.",
    },
    {
      kind: "decide-proposal",
      command: {
        _tag: "decide-proposal",
        proposal: { recordId: "proposal-a", revision: 1 },
        sharedProjectId: "project-a",
        decision: "reject",
      },
      query: { _tag: "record", recordId: "proposal-a" },
      description:
        "Reject the plan proposal for CoCode. Review the current proposal before you approve.",
    },
    {
      kind: "resolve-review",
      command: {
        _tag: "resolve-review",
        reviewItem: { recordId: "review-a", revision: 1 },
        resolution: "dismiss",
      },
      query: { _tag: "record", recordId: "review-a" },
      description: "Dismiss the suggestion. Review the current suggestion before you approve.",
    },
  ] as const)(
    "[control:sc-req-fresh-preview] SCP-REQ-1 sends a $kind request through a fresh preview that names the requested change and offers no direct approval",
    ({ command, query, description }) => {
      const page = Page.buildPage(
        account({ pendingRequests: [request(command)] }),
        context(),
        "memories",
        firstPages,
      );
      const row = page.attention.requests[0];
      expect(row?.proposer).toBe("Requested by Claude in “Fix relay 1102” on MacBook Pro");
      expect(row?.description).toBe(description);
      expect(row?.approve).toBeNull();
      expect(row?.review?.intent).toMatchObject({
        kind: "query",
        query,
        request: { requestId: "request-a" },
      });
      expect(row?.reject.intent).toMatchObject({
        kind: "control",
        command: { _tag: "decide-control-request", requestId: "request-a", decision: "reject" },
      });
    },
  );

  it("shows archive limits in MB with at most one decimal and rounds a typed limit, with a decimal point or comma, to whole bytes", () => {
    const page = Page.buildPage(
      account({
        usage: { storedBytes: 1_048_576, limitBytes: 10_000_000, state: "ok" },
        pendingRequests: [request({ _tag: "set-storage-limit", limitBytes: 10_000_000 })],
      }),
      context(),
      "memories",
      firstPages,
    );
    expect(page.attention.requests[0]?.description).toBe(
      "Set the archive limit to 9.5 MB. Existing history stays.",
    );
    expect(page.summary.usage.detail.startsWith("9.5 MB archive limit.")).toBe(true);
    const limit = page.summary.changeLimit;
    if (limit.kind !== "form") throw new Error("Expected the archive limit form");
    expect(limit.form.fields[0]?.value).toBe("9.5");
    expect(["1.1", "1,1"].map((typed) => buildControl(limit.form, { limit: typed }))).toMatchObject(
      [
        { _tag: "Success", success: { _tag: "set-storage-limit", limitBytes: 1_153_434 } },
        { _tag: "Success", success: { _tag: "set-storage-limit", limitBytes: 1_153_434 } },
      ],
    );
  });

  it.each([
    {
      name: "an empty archive",
      usage: { storedBytes: 0, limitBytes: 26_214_400, state: "ok" },
      title: "0 KB stored",
      amount: {
        kind: "limited",
        text: "0 KB of 25 MB used",
        usedBytes: 0,
        limitBytes: 26_214_400,
        tone: "neutral",
      },
    },
    {
      name: "an archive of one byte",
      usage: { storedBytes: 1, limitBytes: 26_214_400, state: "ok" },
      title: "1 KB stored",
      amount: {
        kind: "limited",
        text: "1 KB of 25 MB used",
        usedBytes: 1,
        limitBytes: 26_214_400,
        tone: "neutral",
      },
    },
    {
      name: "an archive of 1023 KB",
      usage: { storedBytes: 1_047_552, limitBytes: 26_214_400, state: "ok" },
      title: "1023 KB stored",
      amount: {
        kind: "limited",
        text: "1023 KB of 25 MB used",
        usedBytes: 1_047_552,
        limitBytes: 26_214_400,
        tone: "neutral",
      },
    },
    {
      name: "an archive one byte above 1023 KB",
      usage: { storedBytes: 1_047_553, limitBytes: 26_214_400, state: "ok" },
      title: "1 MB stored",
      amount: {
        kind: "limited",
        text: "1 MB of 25 MB used",
        usedBytes: 1_047_553,
        limitBytes: 26_214_400,
        tone: "neutral",
      },
    },
    {
      name: "79 percent of the limit",
      usage: { storedBytes: 20_709_376, limitBytes: 26_214_400, state: "ok" },
      title: "19.8 MB stored",
      amount: {
        kind: "limited",
        text: "19.8 MB of 25 MB used",
        usedBytes: 20_709_376,
        limitBytes: 26_214_400,
        tone: "neutral",
      },
    },
    {
      name: "80 percent of the limit",
      usage: { storedBytes: 20_971_520, limitBytes: 26_214_400, state: "near-limit" },
      title: "20 MB stored",
      amount: {
        kind: "limited",
        text: "20 MB of 25 MB used",
        usedBytes: 20_971_520,
        limitBytes: 26_214_400,
        tone: "warning",
      },
    },
    {
      name: "a full archive",
      usage: { storedBytes: 26_214_400, limitBytes: 26_214_400, state: "uploads-paused" },
      title: "25 MB stored",
      amount: {
        kind: "limited",
        text: "25 MB of 25 MB used",
        usedBytes: 26_214_400,
        limitBytes: 26_214_400,
        tone: "error",
      },
    },
    {
      name: "a full archive that the relay still reports as below the limit",
      usage: { storedBytes: 26_214_400, limitBytes: 26_214_400, state: "ok" },
      title: "25 MB stored",
      amount: {
        kind: "limited",
        text: "25 MB of 25 MB used",
        usedBytes: 26_214_400,
        limitBytes: 26_214_400,
        tone: "neutral",
      },
    },
    {
      name: "no limit",
      usage: { storedBytes: 1_048_576, limitBytes: null, state: "ok" },
      title: "1 MB stored",
      amount: {
        kind: "no-limit",
        text: "1 MB used. No archive limit is set.",
        tone: "neutral",
      },
    },
    {
      name: "a small archive with no limit",
      usage: { storedBytes: 40_960, limitBytes: null, state: "ok" },
      title: "40 KB stored",
      amount: {
        kind: "no-limit",
        text: "40 KB used. No archive limit is set.",
        tone: "neutral",
      },
    },
  ] as const)(
    "[control:sc-usage-amount] SCP-USAGE states the archive usage as text with a tone from the relay state for $name",
    ({ usage, title, amount }) => {
      const shown = Page.buildPage(account({ usage }), context(), "memories", firstPages).summary
        .usage;
      expect({ title: shown.title, amount: shown.amount }).toEqual({ title, amount });
    },
  );

  it("[control:sc-import-volume-unit] SCP-USAGE states the import review volume in the archive usage units, so a small preview never reads 0.0 MB", () => {
    expect(
      [8, 3_145_728].map((reviewedBytes) =>
        Page.LABELS.importReview.volume({
          coverage: "complete",
          volume: {
            visitedEntries: 1,
            contentFilesRead: 1,
            contentBytesRead: reviewedBytes,
            reviewedBytes,
          },
        }),
      ),
    ).toEqual([
      "1 file read for review · 1 KB · Scan complete",
      "1 file read for review · 3 MB · Scan complete",
    ]);
  });

  it("[control:sc-req-full-text] SCP-REQ-1 shows the full text of any other request before it can be approved", () => {
    const target = {
      _tag: "thread",
      environmentId: "env-a",
      threadId: "thread-a",
    } as const;
    const page = Page.buildPage(
      account({
        pendingRequests: [request({ _tag: "set-exposure", target, enabled: true })],
      }),
      context(),
      "memories",
      firstPages,
    );
    const text =
      "Turn sharing on for “Fix relay 1102” on MacBook Pro. It receives eligible shared context while its project is linked.";
    expect(page.attention.requests[0]).toMatchObject({
      title: "Change context sharing",
      description: text,
      review: null,
      approve: {
        name: `Approve: Change context sharing · ${text}`,
        intent: {
          kind: "control",
          command: { _tag: "decide-control-request", requestId: "request-a", decision: "accept" },
          confirmation: text,
        },
      },
    });
  });

  it("[control:sc-req-import-reject] SCP-REQ-2 tells the user to reject an import request after their own import and gates Review files like the folder row", () => {
    const command = {
      _tag: "authorize-import",
      environmentId: "env-a",
      previewId: "preview-a",
      rootId: "root-a",
      sharedProjectId: "project-a",
      selections: [],
    } as const;
    const pending = account({
      controls: { ...baseOverview.controls, providerRoots: [activeRoot] },
      pendingRequests: [request(command)],
    });
    expect(
      Page.buildPage(pending, context(), "memories", firstPages).attention.requests[0],
    ).toMatchObject({
      description:
        "Review files opens your own import from this folder. After you import, reject this request.",
      review: {
        intent: { kind: "scan", root: { rootId: "root-a" } },
        blocked: "Link a project on MacBook Pro before you import.",
      },
      approve: null,
    });
    const linkedOffline = account({
      controls: { ...baseOverview.controls, providerRoots: [activeRoot] },
      links: [link("checkout-a", "active")],
      pendingRequests: [request(command)],
    });
    expect(
      Page.buildPage(
        linkedOffline,
        context({ environments: [place(macbook, "MacBook Pro", "offline")] }),
        "memories",
        firstPages,
      ).attention.requests[0]?.review?.blocked,
    ).toBe("Connect to MacBook Pro from this device first.");
    const revoked = account({
      controls: {
        ...baseOverview.controls,
        providerRoots: [{ ...activeRoot, state: "revoked" }],
      },
      pendingRequests: [request(command)],
    });
    expect(
      Page.buildPage(revoked, context(), "memories", firstPages).attention.requests[0],
    ).toMatchObject({
      description: "This folder is no longer approved. Reject this request.",
      review: null,
      approve: null,
    });
  });

  it("[control:sc-review-to-review] SCP-REVIEW-1 lists review items under To review with their decisions and reason and counts them in Needs your review", () => {
    const memory = decodeRecord({
      recordId: "memory-a",
      revision: 1,
      changedAt: 1,
      author: { _tag: "routine", runId: "run-a", claimEpoch: 1 },
      body: {
        _tag: "memory",
        scope: { _tag: "personal" },
        claim: "Run vp run check:changed before every push.",
        basis: "repository-observation",
        evidence: [],
      },
    });
    const data = account({ reviewItems: 3 }, [
      reviewItem("review-a", "Use pnpm for installs."),
      memory,
      reviewItem("review-b", "Build the relay app once."),
      reviewItem("review-c", "Keep comments short."),
    ]);
    const page = Page.buildPage(data, context(), "review", firstPages);
    expect(page.attention.review).toEqual({
      label: "3 suggestions to review",
      action: "Review",
      filter: "review",
    });
    expect(page.records.rows.map((row) => row.key)).toEqual(["review-a", "review-b", "review-c"]);
    expect(page.records.rows[0]).toMatchObject({
      text: "Use pnpm for installs.",
      provenance: "From day dream · Uncertain or in conflict with a memory",
    });
    expect(page.records.rows[0]?.decisions.map((action) => action.intent)).toMatchObject([
      {
        label: "Accept",
        command: { _tag: "resolve-review", resolution: "accept-candidate" },
      },
      { label: "Dismiss", command: { _tag: "resolve-review", resolution: "dismiss" } },
    ]);
    expect(
      page.records.rows[0]?.decisions[0]?.intent.kind === "control"
        ? page.records.rows[0]?.decisions[0]?.intent.confirmation
        : "unexpected",
    ).toBeUndefined();
    const contested = decodeRecord({
      ...encodeRecord(reviewItem("review-d", "Use npm for installs.")),
      body: {
        _tag: "review-item",
        reason: "correction-dispute",
        scope: { _tag: "personal" },
        candidate: "Use npm for installs.",
        sources: [],
        contests: { recordId: "memory-a", revision: 1 },
      },
    });
    const dispute = Page.buildPage(
      account({ reviewItems: 1 }, [contested, memory]),
      context(),
      "review",
      firstPages,
    ).records.rows[0];
    const shownMemory = { kind: "loaded", text: "Run vp run check:changed before every push." };
    expect(dispute).toMatchObject({
      text: "Use npm for installs.",
      currentMemory: shownMemory,
      provenance: "From day dream · Disputes your memory",
    });
    expect(dispute?.decisions.map((action) => action.intent.label)).toEqual([
      "Accept",
      "Keep current",
      "Dismiss",
    ]);
    const underReview = (
      records: ReadonlyArray<SharedRecord>,
      contestedRecords: ContestedRecords,
    ) =>
      Page.buildPage(
        { ...account({ reviewItems: 1 }, records), contestedRecords },
        context(),
        "review",
        firstPages,
      ).records.rows[0]?.currentMemory;
    expect([
      underReview([contested], { kind: "loaded", records: [memory] }),
      underReview([contested], { kind: "loaded", records: [] }),
      underReview([contested], { kind: "failed" }),
      underReview([contested, memory], { kind: "failed" }),
    ]).toEqual([
      shownMemory,
      null,
      { kind: "failed", text: "Current memory could not load." },
      shownMemory,
    ]);
    expect(
      Page.buildPage(data, context(), "memories", firstPages).records.rows.map((row) => row.key),
    ).toEqual(["memory-a"]);
    const waiting = (reviewItems: number, planProposals: number) => {
      const built = Page.buildPage(
        account({ reviewItems, planProposals }),
        context(),
        "memories",
        firstPages,
      );
      return [
        built.attention.review?.label ?? built.attention.empty,
        built.records.filters.find((filter) => filter.value === "review")?.count,
      ];
    };
    expect([waiting(1, 2), waiting(0, 1), waiting(0, 0)]).toEqual([
      ["1 suggestion and 2 plan proposals to review", 3],
      ["1 plan proposal to review", 1],
      ["No requests from agents or day dream. You decide each request.", null],
    ]);
  });

  it("[control:sc-daydream-any-project] SCP-DAYDREAM-1 checks any project on each environment and names every skipped environment", () => {
    const studio = EnvironmentId.make("env-c");
    const laptop = EnvironmentId.make("env-d");
    const oldMac = EnvironmentId.make("env-e");
    const data = account({
      environments: [macbook, meulyn, studio, laptop, oldMac].map((environmentId) => ({
        environmentId,
        state: environmentId === oldMac ? "relink-required" : "bound",
        lastSyncedRevision: 42,
      })),
    });
    const page = Page.buildPage(
      data,
      context({
        environments: [
          place(macbook, "MacBook Pro"),
          place(meulyn, "meulyn"),
          place(studio, "Studio", "offline"),
          place(laptop, "Laptop", "no-settings-access"),
          place(oldMac, "Old Mac"),
        ],
        projects: [
          { environmentId: macbook, localProjectId: checkout, name: "cocode" },
          { environmentId: macbook, localProjectId: ProjectId.make("checkout-b"), name: "relay" },
          { environmentId: oldMac, localProjectId: ProjectId.make("checkout-e"), name: "old" },
        ],
      }),
      "memories",
      firstPages,
    );
    expect(page.dayDream.checkModels).toEqual({
      label: "Check models",
      targets: [
        {
          environmentId: macbook,
          name: "MacBook Pro",
          projectId: checkout,
          accountId: AccountId.make("account-a"),
        },
      ],
      skipped: [
        { environmentId: meulyn, reason: "No project on meulyn." },
        {
          environmentId: studio,
          reason: "Connect to Studio from this device first.",
        },
        {
          environmentId: laptop,
          reason: "Connect to Laptop with settings access first.",
        },
        { environmentId: oldMac, reason: "Old Mac needs a relink." },
      ],
      blocked: null,
    });
    expect(page.dayDream.models.kind).toBe("unchecked");
    expect(page.environments.rows.map((row) => row.check.kind)).toEqual([
      "ready",
      "blocked",
      "blocked",
      "blocked",
      "ready",
    ]);
  });

  it("[control:sc-daydream-client-models] lists the model day dream uses on each checked environment, or why it has none, and turns on with no model choice", () => {
    const studio = EnvironmentId.make("env-c");
    const laptop = EnvironmentId.make("env-d");
    const oldMac = EnvironmentId.make("env-e");
    const garage = EnvironmentId.make("env-f");
    const office = EnvironmentId.make("env-g");
    const attic = EnvironmentId.make("env-h");
    const ready = { _tag: "ready", provider: "Codex", model: "GPT-5.4", replaces: null } as const;
    const data = account({
      environments: [macbook, meulyn, studio, laptop, oldMac, garage, office, attic].map(
        (environmentId) => ({
          environmentId,
          state: environmentId === oldMac ? "relink-required" : "bound",
          lastSyncedRevision: 42,
        }),
      ),
      links: [macbook, studio, oldMac, garage, office, attic].map((environmentId) =>
        link(`checkout-${environmentId}`, "active", true, environmentId),
      ),
    });
    const page = Page.buildPage(
      data,
      context({
        environments: [
          place(macbook, "MacBook Pro"),
          place(meulyn, "meulyn"),
          place(studio, "Studio"),
          place(laptop, "Laptop"),
          place(oldMac, "Old Mac"),
          place(garage, "Garage"),
          place(office, "Office"),
          place(attic, "Attic"),
        ],
        projects: [oldMac, garage, office, attic].map((environmentId) => ({
          environmentId,
          localProjectId: checkout,
          name: "cocode",
        })),
        checks: new Map([
          [macbook, checked(ready)],
          [meulyn, checked({ _tag: "ready", provider: "Claude", model: "Haiku", replaces: null })],
          [studio, checked({ _tag: "unavailable", reason: "not-ready", provider: "Claude" })],
          [laptop, checked()],
          [oldMac, checked(ready)],
          [
            garage,
            checked(ready, { availability: { kind: "signed-out" }, relayUnreachable: true }),
          ],
          [office, checked(ready, { relayUnreachable: true })],
          [
            attic,
            checked(ready, {
              availability: { kind: "held", accountId: "account-a", reason: "recovery-hold" },
            }),
          ],
        ]),
      }),
      "memories",
      firstPages,
    );
    const dayDream = page.dayDream;
    expect(dayDream.status).toEqual({
      label: "Off",
      tone: "neutral",
      enabled: false,
      blocker: null,
    });
    expect(dayDream.checkModels.label).toBe("Check models");
    expect(dayDream.models).toEqual({
      kind: "checked",
      rows: [
        { key: macbook, text: "MacBook Pro: Codex · GPT-5.4" },
        { key: meulyn, text: "No linked project on meulyn" },
        { key: studio, text: "Studio: Claude is not ready for text generation" },
        { key: laptop, text: "Update CoCode on Laptop to run day dream" },
        { key: oldMac, text: "Old Mac needs a relink" },
        { key: garage, text: "Garage cannot reach CoCode Connect" },
        { key: office, text: "Office cannot reach CoCode Connect" },
        {
          key: attic,
          text: "Attic: sharing is paused while CoCode Connect checks your account data",
        },
      ],
    });
    expect(dayDream.checkModels.skipped.map((item) => item.environmentId)).not.toContain(oldMac);
    expect(dayDream.enable).toMatchObject({
      kind: "control",
      command: {
        _tag: "set-routine",
        enabled: true,
        schedule: { localTime: "03:00", timeZone: "Europe/London" },
        profile: null,
      },
    });
    if (dayDream.edit.kind !== "form") throw new Error("Schedule is not a form");
    expect(dayDream.edit.form.fields.map((item) => [item.name, item.value])).toEqual([
      ["time", "03:00"],
      ["zone", "Europe/London"],
    ]);
    const dueAt = "2026-07-09T02:00:00.000Z";
    const due = account({ dueNow: { dueKey: "Europe/London:2026-07-09", dueAt } });
    expect([
      dayDream.schedule,
      Page.buildPage(due, context(), "memories", firstPages).dayDream.schedule,
    ]).toEqual([
      `Daily at 03:00 ${scheduleTimeZoneLabel("Europe/London")}`,
      `Daily at 03:00 ${scheduleTimeZoneLabel("Europe/London", dueAt)}`,
    ]);
    expect(
      buildControl(dayDream.edit.form, { time: "04:30", zone: "Europe/London" }),
    ).toMatchObject({
      _tag: "Success",
      success: {
        _tag: "set-routine",
        enabled: false,
        schedule: { localTime: "04:30", timeZone: "Europe/London" },
        profile: null,
      },
    });
  });

  it("marks the check of an environment that is no longer connected and leaves it out of day dream readiness", () => {
    const page = Page.buildPage(
      account({
        controls: {
          ...baseOverview.controls,
          routine: { ...baseOverview.controls.routine, enabled: true },
        },
        links: [link("checkout-a", "active")],
      }),
      context({
        environments: [place(macbook, "MacBook Pro", "offline")],
        checks: new Map([
          [
            macbook,
            checked({ _tag: "ready", provider: "Codex", model: "GPT-5.4", replaces: null }),
          ],
        ]),
      }),
      "memories",
      firstPages,
    );
    expect(page.environments.rows[0]?.local).toMatchObject({
      kind: "checked",
      status: { label: "In sync" },
      detail:
        "0 uploads waiting, 0 held, 0 not shared. This result is from before this device lost its connection.",
    });
    expect(page.dayDream.models.kind).toBe("unchecked");
  });

  it("shows a failed check on its environment row and with the day dream models", () => {
    const failure = "Could not check MacBook Pro. Try again.";
    const page = Page.buildPage(
      account(),
      context({ failed: new Map([[macbook, failure]]) }),
      "memories",
      firstPages,
    );
    expect(page.environments.rows[0]?.local).toEqual({ kind: "failed", text: failure });
    expect(page.dayDream.models).toEqual({
      kind: "checked",
      rows: [{ key: macbook, text: failure }],
    });
  });

  it.each([
    {
      name: "no linked project",
      links: [],
      checks: [],
      status: {
        label: "On",
        tone: "warning",
        blocker: "No environment has a linked project, so day dream has nothing to run on.",
      },
    },
    {
      name: "no environment is checked yet",
      links: [link("checkout-a", "active")],
      checks: [],
      status: { label: "On", tone: "neutral", blocker: null },
    },
    {
      name: "no checked environment can run it",
      links: [link("checkout-a", "active")],
      checks: [
        [macbook, checked({ _tag: "unavailable", reason: "not-ready", provider: null })],
      ] as const,
      status: {
        label: "On",
        tone: "warning",
        blocker: "No checked environment can run day dream. Check models lists why.",
      },
    },
    {
      name: "a checked environment can run it",
      links: [link("checkout-a", "active")],
      checks: [
        [macbook, checked({ _tag: "ready", provider: "Codex", model: "GPT-5.4", replaces: null })],
      ] as const,
      status: { label: "On", tone: "success", blocker: null },
    },
  ])("says whether day dream that is on can run when $name", ({ links, checks, status }) => {
    const data = account({
      controls: {
        ...baseOverview.controls,
        routine: { ...baseOverview.controls.routine, enabled: true },
      },
      links,
    });
    const dayDream = Page.buildPage(
      data,
      context({ checks: new Map(checks) }),
      "memories",
      firstPages,
    ).dayDream;
    expect(dayDream.status).toEqual({ ...status, enabled: true });
    expect([dayDream.enable, dayDream.disable, dayDream.runNow]).toMatchObject([
      null,
      {
        kind: "control",
        command: {
          _tag: "set-routine",
          enabled: false,
          schedule: baseOverview.controls.routine.schedule,
          profile: null,
        },
      },
      { kind: "control", command: { _tag: "request-run-now", purpose: "day-dream" } },
    ]);
  });

  it.each([
    {
      name: "the lease runs past the relay read",
      readAt: { readAt: "2026-11-09T02:05:00.000Z" },
      status: { label: "Running on MacBook Pro", tone: "info" },
      outcomes: "Running",
    },
    {
      name: "the lease ended at the relay read",
      readAt: { readAt: "2026-11-09T02:10:00.000Z" },
      status: { label: "Waiting to be picked up again", tone: "warning" },
      outcomes: "Waiting to be picked up again",
    },
    {
      name: "the relay sends no read time",
      readAt: {},
      status: { label: "Running on MacBook Pro", tone: "info" },
      outcomes: "Running",
    },
  ])(
    "names the environment of a claimed run, or shows that its claim lapsed, when $name",
    ({ readAt, status, outcomes }) => {
      const data = account({
        ...readAt,
        runs: [
          dayDreamRun("run-a", {
            _tag: "claimed",
            environmentId: "env-a",
            claimEpoch: 1,
            leaseExpiresAt: "2026-11-09T02:10:00.000Z",
          }),
        ],
      });
      const runs = Page.buildPage(data, context(), "memories", firstPages).dayDream.runs;
      expect(runs.map((row) => row.status)).toEqual([status]);
      expect(runOutcomesHeading(data)).toBe(outcomes);
    },
  );

  it.each([
    {
      name: "every input was processed",
      outcomes: { processed: 3, failed: 0, ineligible: 0 },
      status: { label: "Completed", tone: "success" },
      counts: "3 processed",
    },
    {
      name: "some inputs failed",
      outcomes: { processed: 3, failed: 9, ineligible: 1 },
      status: { label: "Completed with failures", tone: "warning" },
      counts: "3 processed, 9 failed, 1 skipped",
    },
    {
      name: "every selected input failed",
      outcomes: { processed: 0, failed: 12, ineligible: 0 },
      status: { label: "Failed", tone: "error" },
      counts: "12 failed",
    },
  ])("shows a published run with its input results when $name", ({ outcomes, status, counts }) => {
    const inputOutcomes = (["processed", "failed", "ineligible"] as const).flatMap((outcome) =>
      Array.from({ length: outcomes[outcome] }, (_, index) => ({
        input: { sourceUnitId: `${outcome}-${index}` },
        outcome,
        ...(outcome === "failed" ? { reason: "generation-failed" as const } : {}),
      })),
    );
    const data = account({
      runs: [dayDreamRun("run-a", { _tag: "published", publishedAt: 5 }, { inputOutcomes })],
    });
    const [row] = Page.buildPage(data, context(), "memories", firstPages).dayDream.runs;
    expect([row?.status, row?.detail.split(" · ")[0]]).toEqual([status, counts]);
    expect(runOutcomesHeading(data)).toBe(status.label);

    // Summary mode omits per-input inputOutcomes and supplies aggregate outcomeCounts instead.
    const summaryData = account({
      runs: [
        dayDreamRun(
          "run-a",
          { _tag: "published", publishedAt: 5 },
          { outcomeCounts: { ...outcomes, cancelled: 0 } },
        ),
      ],
    });
    const [summaryRow] = Page.buildPage(summaryData, context(), "memories", firstPages).dayDream
      .runs;
    expect([summaryRow?.status, summaryRow?.detail.split(" · ")[0]]).toEqual([status, counts]);
  });

  it("titles day dream runs by what started them and says how many older runs are hidden", () => {
    const data = account({
      runs: [
        dayDreamRun(
          "run-c",
          { _tag: "pending", reason: "no-eligible-environment" },
          { dueKey: "manual:57", requestedAt: "2026-11-09T14:02:00.000Z" },
        ),
        dayDreamRun("run-b", { _tag: "published", publishedAt: 50 }),
        dayDreamRun(
          "run-a",
          { _tag: "published", publishedAt: 40 },
          { dueKey: "followup:run-z:41" },
        ),
      ],
      olderRunCount: 3,
    });
    const dayDream = Page.buildPage(data, context(), "memories", firstPages).dayDream;
    expect(dayDream.runs.map((row) => [row.title, row.outcomes.name])).toEqual([
      ["Run now · 2026-11-09T14:02:00.000Z", "Input outcomes: Run now · 2026-11-09T14:02:00.000Z"],
      ["Scheduled run · 9 Nov 2026", "Input outcomes: Scheduled run · 9 Nov 2026"],
      ["Follow-up run", "Input outcomes: Follow-up run"],
    ]);
    expect(dayDream.olderRuns).toBe("3 older runs are not shown.");
  });

  it("[control:sc-pass-page-row] SCP-PASS-ROW gives one row for each pass with its progress and state, hides its batches, holds Run now while a pass runs and says that a large capture was skipped", () => {
    const routineOn = {
      ...baseOverview.controls,
      routine: { ...baseOverview.controls.routine, enabled: true },
    };
    const liveLease = {
      _tag: "claimed",
      environmentId: "env-a",
      claimEpoch: 2,
      leaseExpiresAt: "2026-11-14T10:40:00.000Z",
    } as const;
    const pending = { _tag: "pending", reason: "no-eligible-environment" } as const;
    const running = dayDreamPass(
      "pass-run",
      { _tag: "running" },
      {
        dueKey: "manual:57",
        requestedAt: "2026-11-14T10:00:00.000Z",
        openBatch: { runId: "batch-3", state: liveLease },
        nextBatchAt: relayReadAt,
      },
    );
    const older = [
      dayDreamPass(
        "pass-done",
        { _tag: "done" },
        {
          dueKey: "Europe/London:2026-11-13",
          total: 40,
          outcomes: { processed: 40, failed: 0, ineligible: 2, cancelled: 0 },
          batches: 2,
        },
      ),
      dayDreamPass(
        "pass-barren",
        { _tag: "stopped", reason: "no-progress" },
        {
          dueKey: "Europe/London:2026-11-12",
          outcomes: { processed: 5, failed: 4, ineligible: 0, cancelled: 0 },
          batches: 4,
        },
      ),
      dayDreamPass(
        "pass-replaced",
        { _tag: "stopped", reason: "replaced" },
        {
          dueKey: "Europe/London:2026-11-11",
          joinedRequests: 1,
        },
      ),
      dayDreamPass(
        "pass-off",
        { _tag: "cancelled" },
        {
          dueKey: "Europe/London:2026-11-10",
          outcomes: { processed: 0, failed: 0, ineligible: 0, cancelled: 6 },
          batches: 1,
        },
      ),
    ];
    const batchRun = dayDreamRun("batch-3", liveLease, {
      dueKey: "followup:pass-run:61",
      requestedAt: "2026-11-14T10:20:00.000Z",
      passId: "pass-run",
    });
    const legacyRun = dayDreamRun("run-legacy", { _tag: "published", publishedAt: 30 });
    const today = (at: DateTime.Utc) => DateTime.formatIso(at).startsWith("2026-11-14");
    const dayWords = context({
      formatTime: (at) => (today(at) ? clock(at) : `tomorrow at ${clock(at)}`),
      formatWhen: (at) => (today(at) ? `at ${clock(at)}` : `tomorrow at ${clock(at)}`),
    });
    const dayDreamOf = (overview: Partial<OverviewInput>, pageContext = context()) =>
      Page.buildPage(
        account({
          readAt: relayReadAt,
          controls: routineOn,
          links: [link("checkout-a", "active")],
          ...overview,
        }),
        pageContext,
        "memories",
        firstPages,
      ).dayDream;
    const shown = (overview: Partial<OverviewInput>, pageContext?: Page.PageContext) => {
      const dayDream = dayDreamOf(overview, pageContext);
      return {
        rows: dayDream.runs.map((row) => [
          row.title,
          row.status.label,
          row.status.tone,
          row.detail,
          row.outcomes.intent.kind === "query" ? row.outcomes.intent.query : null,
        ]),
        runNow: dayDream.runNow?.label ?? null,
        running: dayDream.running,
        olderRuns: dayDream.olderRuns,
      };
    };
    const queued = (patch: Partial<PassInput>, pageContext?: Page.PageContext) =>
      shown(
        { passes: [dayDreamPass("pass-run", { _tag: "running" }, patch)], runs: [] },
        pageContext,
      ).rows[0];
    const openLine = {
      runId: "batch-3",
      dueKey: "followup:pass-run:61",
      requestedAt: "2026-11-14T10:20:00.000Z",
      outcomes: { processed: 0, failed: 0, ineligible: 0, cancelled: 0 },
    };
    const batchesView = (
      pass: PassInput,
      open: { readonly state: typeof liveLease | typeof pending; readonly inputCount: number },
    ) =>
      previewResult(
        decodeQueryResult({
          _tag: "pass",
          pass,
          batches: [
            { ...openLine, ...open },
            {
              runId: "batch-2",
              dueKey: "followup:pass-run:59",
              requestedAt: "2026-11-14T10:10:00.000Z",
              state: { _tag: "published", publishedAt: 60 },
              inputCount: 14,
              outcomes: { processed: 10, failed: 1, ineligible: 3, cancelled: 0 },
            },
            {
              runId: "batch-1",
              dueKey: "manual:57",
              requestedAt: "2026-11-14T10:00:00.000Z",
              state: { _tag: "published", publishedAt: 58 },
              inputCount: 2,
              outcomes: { processed: 2, failed: 0, ineligible: 0, cancelled: 0 },
            },
          ],
        }),
        account({ readAt: relayReadAt, links: [link("checkout-a", "active")] }),
      );
    const passView = batchesView(running, { state: liveLease, inputCount: 32 });
    const waitingView = batchesView(
      dayDreamPass(
        "pass-run",
        { _tag: "running" },
        { openBatch: { runId: "batch-3", state: pending } },
      ),
      { state: pending, inputCount: 0 },
    );
    const tooLarge = previewResult(
      decodeQueryResult({
        _tag: "run",
        run: dayDreamRun(
          "batch-2",
          { _tag: "published", publishedAt: 60 },
          {
            passId: "pass-run",
            inputOutcomes: [
              {
                input: { sourceUnitId: "unit-large" },
                outcome: "ineligible",
                reason: "budget",
                detail: "too-large",
              },
              { input: { sourceUnitId: "unit-a" }, outcome: "processed" },
              { input: { sourceUnitId: "unit-b" }, outcome: "ineligible", reason: "budget" },
            ],
          },
        ),
      }),
      account(),
    );
    const progress = "12 of 40 processed, 1 failed, 3 skipped · 3 batches";

    expect({
      running: shown({
        passes: [running, ...older],
        runs: [batchRun, legacyRun],
        olderRunCount: 30,
        olderRunCountWithoutPass: 2,
      }),
      queued: [
        queued({ nextBatchAt: "2026-11-14T10:31:00.000Z" }),
        queued({ nextBatchAt: "2026-11-14T10:31:00.000Z" }, dayWords),
        queued({ nextBatchAt: "2026-11-15T03:00:00.000Z" }, dayWords),
        queued({
          openBatch: { runId: "batch-3", state: { ...liveLease, leaseExpiresAt: relayReadAt } },
          nextBatchAt: relayReadAt,
        }),
        queued({ openBatch: { runId: "batch-4", state: pending } }),
      ],
      done: shown({ passes: older.slice(0, 1), runs: [], olderRunCount: 4 }),
    }).toEqual({
      running: {
        rows: [
          [
            "Run now · 2026-11-14T10:00:00.000Z",
            "Running on MacBook Pro",
            "info",
            progress,
            { _tag: "pass", passId: "pass-run" },
          ],
          [
            "Scheduled run · 13 Nov 2026",
            "Completed",
            "success",
            "40 of 40 processed, 2 skipped · 2 batches",
            { _tag: "pass", passId: "pass-done" },
          ],
          [
            "Scheduled run · 12 Nov 2026",
            "Stopped",
            "warning",
            "5 of 40 processed, 4 failed · 4 batches · Its last batch processed nothing.",
            { _tag: "pass", passId: "pass-barren" },
          ],
          [
            "Scheduled run · 11 Nov 2026",
            "Stopped",
            "neutral",
            `${progress} · 1 Run now request joined · The next night's pass replaced it.`,
            { _tag: "pass", passId: "pass-replaced" },
          ],
          [
            "Scheduled run · 10 Nov 2026",
            "Cancelled",
            "neutral",
            "0 of 40 processed, 6 cancelled · 1 batch",
            { _tag: "pass", passId: "pass-off" },
          ],
          [
            "Scheduled run · 9 Nov 2026",
            "Completed",
            "success",
            "12 inputs",
            { _tag: "run", runId: "run-legacy" },
          ],
        ],
        runNow: null,
        running: "Day dream is running",
        olderRuns: "2 older runs are not shown.",
      },
      queued: [
        [
          "Scheduled run · 14 Nov 2026",
          "Queued",
          "info",
          `${progress} · Next batch at 2026-11-14T10:31:00.000Z`,
          { _tag: "pass", passId: "pass-run" },
        ],
        [
          "Scheduled run · 14 Nov 2026",
          "Queued",
          "info",
          `${progress} · Next batch at 10:31`,
          { _tag: "pass", passId: "pass-run" },
        ],
        [
          "Scheduled run · 14 Nov 2026",
          "Queued",
          "info",
          `${progress} · Next batch tomorrow at 03:00`,
          { _tag: "pass", passId: "pass-run" },
        ],
        [
          "Scheduled run · 14 Nov 2026",
          "Queued",
          "info",
          `${progress} · Waiting for an online environment with a ready model`,
          { _tag: "pass", passId: "pass-run" },
        ],
        [
          "Scheduled run · 14 Nov 2026",
          "Queued",
          "info",
          `${progress} · Waiting for an online environment with a ready model`,
          { _tag: "pass", passId: "pass-run" },
        ],
      ],
      done: {
        rows: [
          [
            "Scheduled run · 13 Nov 2026",
            "Completed",
            "success",
            "40 of 40 processed, 2 skipped · 2 batches",
            { _tag: "pass", passId: "pass-done" },
          ],
        ],
        runNow: "Run now",
        running: null,
        olderRuns: "4 older runs are not shown.",
      },
    });
    expect({
      passView: {
        ...passView,
        lines: passView.lines.map((line) => [
          line.title,
          line.status.label,
          line.detail,
          line.open.name,
          line.open.intent.kind === "query" ? line.open.intent.query : null,
        ]),
      },
      waiting: waitingView.lines.map((line) => line.status),
      tooLarge: tooLarge.text,
    }).toEqual({
      passView: {
        title: "Day dream batches",
        text: `Running\n${progress}`,
        confirm: null,
        lines: [
          [
            "Batch 3",
            "Running",
            "32 inputs",
            "Input outcomes: Batch 3",
            { _tag: "run", runId: "batch-3" },
          ],
          [
            "Batch 2",
            "Completed with failures",
            "10 processed, 1 failed, 3 skipped",
            "Input outcomes: Batch 2",
            { _tag: "run", runId: "batch-2" },
          ],
          [
            "Batch 1",
            "Completed",
            "2 processed",
            "Input outcomes: Batch 1",
            { _tag: "run", runId: "batch-1" },
          ],
        ],
      },
      waiting: [
        { label: "Queued", tone: "info" },
        { label: "Completed with failures", tone: "warning" },
        { label: "Completed", tone: "success" },
      ],
      tooLarge: [
        "Completed",
        "Input 1: Skipped, because it is larger than 64 KB.",
        "Input 2: Processed.",
        "Input 3: Skipped, because the run reached its size limit.",
      ].join("\n"),
    });
  });

  it.each([
    {
      name: "a project is linked",
      links: [link("checkout-a", "active")],
      waiting: "an online environment with a ready model",
    },
    { name: "no project is linked", links: [], waiting: "a linked project" },
  ])(
    "says what a due night and a waiting Run now run wait for when $name",
    ({ links, waiting }) => {
      const data = account({
        links,
        dueNow: { dueKey: "Europe/London:2026-11-09", dueAt: "2026-11-09T03:00:00.000Z" },
        runs: [
          dayDreamRun(
            "run-a",
            { _tag: "pending", reason: "no-eligible-environment" },
            { dueKey: "manual:57" },
          ),
        ],
      });
      const yesterday = context({
        formatTime: (at) => `yesterday at ${clock(at)}`,
        formatWhen: (at) => `yesterday at ${clock(at)}`,
      });
      const dayDream = Page.buildPage(data, yesterday, "memories", firstPages).dayDream;
      expect([dayDream.due, dayDream.runs[0]?.status.label, runOutcomesHeading(data)]).toEqual([
        `Due yesterday at 03:00 · waiting for ${waiting}`,
        `Waiting for ${waiting}`,
        `Waiting for ${waiting}`,
      ]);
    },
  );

  it("shows no due line when no nightly run is due", () => {
    expect(Page.buildPage(account(), context(), "memories", firstPages).dayDream.due).toBeNull();
  });

  it("[control:sc-project-stays] SCP-PROJECT-1 says a shared project stays and hints at linking until one exists", () => {
    const empty = Page.buildPage(
      account({ sharedProjects: [] }),
      context(),
      "memories",
      firstPages,
    );
    expect(empty.projects.link).toBeNull();
    expect(empty.projects.linkHint).toBe("Create a shared project first.");
    expect(empty.summary.coverage).toMatchObject({
      kind: "no-projects",
      next: empty.projects.create,
    });
    const create = empty.projects.create;
    if (create.kind !== "form") throw new Error("Create shared project is not a form");
    expect(create.form.description).toBe(
      "A shared project stays until you use Delete project history, which removes it and unlinks its checkouts. Link each project you want to share yourself.",
    );
    expect(buildControl(create.form, { name: "CoCode" })).toMatchObject({
      _tag: "Success",
      success: { _tag: "create-shared-project", name: "CoCode" },
    });
    const ready = Page.buildPage(account(), context(), "memories", firstPages);
    expect(ready.projects).toMatchObject({ link: { kind: "form" }, linkHint: null });
  });

  it("[control:sc-env-relink-unlink] SCP-ENV-1 says how to link again in CoCode Connect, offers Unlink and shows sync freshness", () => {
    const data = account({
      environments: [{ environmentId: "env-a", state: "relink-required", lastSyncedRevision: 40 }],
      links: [link("checkout-a", "active")],
    });
    const row = Page.buildPage(
      data,
      context({
        checks: new Map([
          [
            macbook,
            checked(undefined, {
              availability: {
                kind: "active",
                accountId: "account-a",
                mode: "current",
                lastSyncedRevision: 40,
              },
            }),
          ],
        ]),
        checkTimes: {
          overviewLoadedAt: DateTime.makeUnsafe(relayReadAt),
          checkedAt: new Map([[macbook, DateTime.makeUnsafe("2026-11-14T10:45:00.000Z")]]),
        },
      }),
      "memories",
      firstPages,
    ).environments.rows[0];
    expect(row).toMatchObject({
      status: { label: "Needs relink" },
      detail: `${relinkSteps} Unlink its projects to stop new capture. Behind your account. Checked 2026-11-14T10:45:00.000Z.`,
    });
    expect(row?.unlink).toMatchObject([
      {
        name: "Unlink cocode on MacBook Pro",
        intent: {
          kind: "control",
          command: {
            _tag: "unlink-project",
            environmentId: "env-a",
            localProjectId: "checkout-a",
            expectedGeneration: 2,
          },
        },
      },
    ]);
    const unreported = account({
      environments: [
        { environmentId: "env-a", state: "relink-required", lastSyncedRevision: null },
        { environmentId: "env-b", state: "bound", lastSyncedRevision: null },
      ],
    });
    expect(
      Page.buildPage(unreported, context(), "memories", firstPages).environments.rows.map(
        (environment) => environment.detail,
      ),
    ).toEqual([relinkSteps, null]);
    const revoked = account({
      environments: [{ environmentId: "env-a", state: "revoked", lastSyncedRevision: null }],
    });
    expect(
      Page.buildPage(revoked, context(), "memories", firstPages).environments.rows[0]?.detail,
    ).toBe(
      "This environment no longer shares with your account. Link it again in CoCode Connect to share from it.",
    );
  });

  const checkedAfterReceipt = "2026-11-14T10:28:00.000Z";
  const syncWords = {
    unknown: [
      {
        name: "an overview with no sync key",
        input: {},
        detail: "Check it to see its sync state.",
      },
      {
        name: "a sync key with no relay read time",
        input: { binding: { sync: receivedAtHead }, readAt: null },
        detail: "Check it to see its sync state.",
      },
      {
        name: "a sync key on an environment that needs a relink",
        input: { binding: { state: "relink-required", sync: receivedAtHead } },
        detail: relinkSteps,
      },
      {
        name: "a check at the head of a revoked environment",
        input: {
          binding: { state: "revoked" },
          check: activeCheck("current", 42),
          checkedAt: checkedAfterReceipt,
        },
        detail:
          "This environment no longer shares with your account. Link it again in CoCode Connect to share from it.",
      },
      {
        name: "a check of an environment with no account link",
        input: {
          check: checked(undefined, { availability: { kind: "signed-out" } }),
          checkedAt: checkedAfterReceipt,
        },
        detail: null,
      },
      {
        name: "a check of an environment that shares with another account",
        input: { check: activeCheck("current", 42, "account-b"), checkedAt: checkedAfterReceipt },
        detail: null,
      },
    ],
    current: [
      {
        name: "a received revision at the head",
        input: { binding: { sync: receivedAtHead } },
        detail: "In sync with your account. Received 4 min ago, as of 2026-11-14T10:30:00.000Z.",
      },
      {
        name: "a check at the head",
        input: { check: activeCheck("current", 42), checkedAt: checkedAfterReceipt },
        detail: "In sync with your account. Checked 2026-11-14T10:28:00.000Z.",
      },
    ],
    behind: [
      {
        name: "a received revision 12 changes below the head",
        input: { binding: { sync: { ...receivedAtHead, revision: 30 } } },
        detail: "Behind your account. Received 4 min ago, as of 2026-11-14T10:30:00.000Z.",
      },
      {
        name: "a check that still reconciles at the head",
        input: { check: activeCheck("reconciling", 42), checkedAt: checkedAfterReceipt },
        detail: "Behind your account. Checked 2026-11-14T10:28:00.000Z.",
      },
    ],
    held: [
      {
        name: "a check of held local data",
        input: {
          check: checked(undefined, {
            availability: { kind: "held", accountId: "account-a", reason: "recovery-hold" },
          }),
          checkedAt: checkedAfterReceipt,
        },
        detail: "Sync held. Checked 2026-11-14T10:28:00.000Z.",
        reason: "recovery-hold",
      },
      {
        name: "a check of an environment that needs a relink",
        input: {
          check: checked(undefined, { availability: { kind: "relink-required" } }),
          checkedAt: checkedAfterReceipt,
        },
        detail: "Sync held. Checked 2026-11-14T10:28:00.000Z.",
        reason: "relink-required",
      },
    ],
    unreachable: [
      {
        name: "a check at the head that cannot reach CoCode Connect",
        input: {
          check: checked(undefined, {
            availability: {
              kind: "active",
              accountId: "account-a",
              mode: "current",
              lastSyncedRevision: 42,
            },
            relayUnreachable: true,
          }),
          checkedAt: checkedAfterReceipt,
        },
        detail: "Cannot reach your CoCode account. Checked 2026-11-14T10:28:00.000Z.",
      },
      {
        name: "a check that stored a failed relay step",
        input: { check: activeCheck("relay-unreachable", 42), checkedAt: checkedAfterReceipt },
        detail: "Cannot reach your CoCode account. Checked 2026-11-14T10:28:00.000Z.",
      },
      {
        name: "a check of an unlinked environment that cannot reach CoCode Connect",
        input: {
          check: checked(undefined, {
            availability: { kind: "signed-out" },
            relayUnreachable: true,
          }),
          checkedAt: checkedAfterReceipt,
        },
        detail: "Cannot reach your CoCode account. Checked 2026-11-14T10:28:00.000Z.",
      },
    ],
  } satisfies Record<
    Page.EnvironmentSync["kind"],
    ReadonlyArray<{
      readonly name: string;
      readonly input: SyncInput;
      readonly detail: string | null;
      readonly reason?: PartitionHoldReason;
    }>
  >;

  it.each(
    Object.entries(syncWords).flatMap(([kind, rows]) =>
      rows.map((row) => ({ kind, reason: null, ...row })),
    ),
  )(
    "[control:sc-sync-words] SCP-SYNC-WORDS and SCP-SYNC-COUNT show $kind with no change count for $name",
    ({ kind, input, detail, reason }) => {
      expect(environmentSync(input)).toEqual({ kind, detail, reason });
    },
  );

  it.each([
    {
      name: "a held check after the receipt beats a stored head",
      binding: { sync: receivedAtHead },
      check: checked(undefined, {
        availability: { kind: "held", accountId: "account-a", reason: "recovery-hold" },
      }),
      checkedAt: checkedAfterReceipt,
      expected: { kind: "held", detail: "Sync held. Checked 2026-11-14T10:28:00.000Z." },
    },
    {
      name: "a lower checked revision after the receipt beats a stored head",
      binding: { sync: receivedAtHead },
      check: activeCheck("current", 40),
      checkedAt: checkedAfterReceipt,
      expected: {
        kind: "behind",
        detail: "Behind your account. Checked 2026-11-14T10:28:00.000Z.",
      },
    },
    {
      name: "a checked head after the receipt beats a stored lower revision",
      binding: { sync: { ...receivedAtHead, revision: 30 } },
      check: activeCheck("current", 42),
      checkedAt: checkedAfterReceipt,
      expected: {
        kind: "current",
        detail: "In sync with your account. Checked 2026-11-14T10:28:00.000Z.",
      },
    },
    {
      name: "a held check before the receipt loses to the stored head",
      binding: { sync: receivedAtHead },
      check: checked(undefined, {
        availability: { kind: "held", accountId: "account-a", reason: "recovery-hold" },
      }),
      checkedAt: "2026-11-14T10:20:00.000Z",
      expected: {
        kind: "current",
        detail: "In sync with your account. Received 4 min ago, as of 2026-11-14T10:30:00.000Z.",
      },
    },
    {
      name: "a lower checked revision at the receipt time loses to the stored head",
      binding: { sync: receivedAtHead },
      check: activeCheck("current", 40),
      checkedAt: receivedAtHead.receivedAt,
      expected: {
        kind: "current",
        detail: "In sync with your account. Received 4 min ago, as of 2026-11-14T10:30:00.000Z.",
      },
    },
    {
      name: "a lower checked revision with no check time loses to the stored head",
      binding: { sync: receivedAtHead },
      check: activeCheck("current", 40),
      checkedAt: undefined,
      expected: {
        kind: "current",
        detail: "In sync with your account. Received 4 min ago, as of 2026-11-14T10:30:00.000Z.",
      },
    },
    {
      name: "a held check after the receipt beats the stored head on a client clock 10 minutes behind",
      binding: { sync: receivedAtHead },
      loadedAt: "2026-11-14T10:20:00.000Z",
      check: checked(undefined, {
        availability: { kind: "held", accountId: "account-a", reason: "recovery-hold" },
      }),
      checkedAt: "2026-11-14T10:21:00.000Z",
      expected: { kind: "held", detail: "Sync held. Checked 2026-11-14T10:21:00.000Z." },
    },
    {
      name: "a held check before the receipt loses to the stored head on a client clock 10 minutes ahead",
      binding: { sync: receivedAtHead },
      loadedAt: "2026-11-14T10:40:00.000Z",
      check: checked(undefined, {
        availability: { kind: "held", accountId: "account-a", reason: "recovery-hold" },
      }),
      checkedAt: "2026-11-14T10:30:00.000Z",
      expected: {
        kind: "current",
        detail: "In sync with your account. Received 4 min ago, as of 2026-11-14T10:30:00.000Z.",
      },
    },
  ])(
    "[control:sc-sync-check-wins] SCP-CHECK-WINS uses a Check only when it reads after the stored time: $name",
    ({ binding, check, checkedAt, expected, ...clock }) => {
      expect(
        environmentSync({
          binding,
          check,
          ...clock,
          ...(checkedAt === undefined ? {} : { checkedAt }),
        }),
      ).toMatchObject(expected);
    },
  );

  it.each([
    {
      name: "a Check at the head",
      input: { check: activeCheck("current", 42), checkedAt: checkedAfterReceipt },
      expected: {
        detail: "In sync with your account. Checked 2026-11-14T10:28:00.000Z.",
        badge: "In sync",
        time: null,
      },
    },
    {
      name: "a Check at the head followed by a newer overview revision",
      input: { check: activeCheck("current", 41), checkedAt: checkedAfterReceipt },
      expected: {
        detail: "Behind your account. Checked 2026-11-14T10:28:00.000Z.",
        badge: "Behind your account",
        time: null,
      },
    },
    {
      name: "a held Check before a newer relay receipt",
      input: {
        binding: { sync: receivedAtHead },
        check: checked(undefined, {
          availability: { kind: "held", accountId: "account-a", reason: "recovery-hold" },
        }),
        checkedAt: "2026-11-14T10:20:00.000Z",
      },
      expected: {
        detail: "In sync with your account. Received 4 min ago, as of 2026-11-14T10:30:00.000Z.",
        badge: "Sharing paused",
        time: "Checked 2026-11-14T10:20:00.000Z.",
      },
    },
  ] satisfies ReadonlyArray<{
    readonly name: string;
    readonly input: SyncInput;
    readonly expected: {
      readonly detail: string;
      readonly badge: string;
      readonly time: string | null;
    };
  }>)(
    "[control:sc-sync-one-verdict] SCP-SYNC-WORDS gives the Check badge the sync line predicate, and the Check time when the line has none: $name",
    ({ input, expected }) => {
      const row = environmentRow(input);
      const local = row?.local.kind === "checked" ? row.local : null;
      expect({ detail: row?.detail, badge: local?.status.label, time: local?.time }).toEqual(
        expected,
      );
    },
  );

  it("[control:sc-usage-null-limit-once] SCP-METER states a missing archive limit once in the usage row, and its badge claims no limit", () => {
    const usage = (state: UsageState, limitBytes: number | null) =>
      Page.buildPage(
        account({ usage: { storedBytes: 1_048_576, limitBytes, state } }),
        context(),
        "memories",
        firstPages,
      ).summary.usage;
    const unlimited = usage("ok", null);
    expect({ detail: unlimited.detail, amount: unlimited.amount.text }).toEqual({
      detail: "History stays until you delete it.",
      amount: "1 MB used. No archive limit is set.",
    });
    expect(
      [usage("ok", null), usage("uploads-paused", null), usage("ok", 26_214_400)].map(
        (shown) => shown.status,
      ),
    ).toEqual([
      null,
      { label: "Uploads paused", tone: "error" },
      { label: "Below the limit", tone: "success" },
    ]);
  });

  it("[control:sc-sync-time-skew] SCP-SYNC-TIME counts a received time back from the relay read time, not from a client clock 10 minutes ahead", () => {
    using _clock = vi
      .spyOn(Date, "now")
      .mockReturnValue(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-14T10:40:00.000Z")));
    expect(
      [
        "2026-11-14T10:29:30.000Z",
        "2026-11-14T10:26:00.000Z",
        "2026-11-14T09:30:00.000Z",
        "2026-11-14T07:30:00.000Z",
        "2026-11-13T10:30:00.000Z",
      ].map(
        (receivedAt) => environmentSync({ binding: { sync: { revision: 42, receivedAt } } }).detail,
      ),
    ).toEqual(
      ["just now", "4 min ago", "1 hour ago", "3 hours ago", "1 day ago"].map(
        (ago) => `In sync with your account. Received ${ago}, as of 2026-11-14T10:30:00.000Z.`,
      ),
    );
  });

  it("says an environment cannot reach the account when its check could not reach CoCode Connect, whatever its sync phase", () => {
    const status = (
      mode: "snapshot-needed" | "reconciling" | "current",
      relayUnreachable: boolean,
      pending = 0,
      lastSyncedRevision = 40,
    ) =>
      decodeStatus({
        ...checked(),
        availability: { kind: "active", accountId: "account-a", mode, lastSyncedRevision },
        uploads: { pending, rejected: 0, held: [] },
        relayUnreachable,
      });
    const environment = (result: SharedContextStatusResult) =>
      Page.buildPage(
        account(),
        context({ checks: new Map([[macbook, result]]) }),
        "memories",
        firstPages,
      ).environments.rows[0];
    const local = (result: SharedContextStatusResult) => {
      const row = environment(result)?.local;
      return row?.kind === "checked" ? { status: row.status, detail: row.detail } : null;
    };
    expect(
      (["snapshot-needed", "reconciling", "current"] as const).map(
        (mode) => local(status(mode, true))?.status,
      ),
    ).toEqual(
      Array.from({ length: 3 }, () => ({
        label: "Cannot reach your CoCode account",
        tone: "warning",
      })),
    );
    expect([
      local(status("current", true))?.detail,
      local(status("current", true, 2))?.detail,
    ]).toEqual([
      "0 uploads waiting, 0 held, 0 not shared.",
      "2 uploads waiting, 0 held, 0 not shared. Changes wait on this environment until it reaches your account.",
    ]);
    expect(local(status("reconciling", false))?.status).toEqual({
      label: "Checking account settings",
      tone: "info",
    });
  });

  it("says a linked environment that could not reach CoCode Connect has not synced yet", () => {
    const result = decodeStatus({
      ...checked(),
      availability: { kind: "signed-out" },
      relayUnreachable: true,
    });
    expect(
      Page.buildPage(
        account(),
        context({ checks: new Map([[macbook, result]]) }),
        "memories",
        firstPages,
      ).environments.rows[0]?.local,
    ).toMatchObject({
      kind: "checked",
      status: { label: "Not synced yet", tone: "warning" },
      detail:
        "This environment could not reach CoCode Connect, so it has not synced with your account yet.",
      clearHeld: null,
    });
  });

  it("explains held local data and held uploads in words with a next step", () => {
    const result = decodeStatus({
      ...checked(),
      availability: { kind: "held", accountId: "account-a", reason: "revoked" },
      uploads: {
        pending: 0,
        rejected: 0,
        held: [
          { reason: "capacity", count: 3 },
          { reason: "incomplete-upload", count: 1 },
        ],
      },
    });
    expect(
      Page.buildPage(
        account(),
        context({ checks: new Map([[macbook, result]]) }),
        "memories",
        firstPages,
      ).environments.rows[0]?.local,
    ).toMatchObject({
      status: { label: "Local data held" },
      detail:
        "This environment's link to your account was revoked. Link it again in CoCode Connect, then clear the held data to share from it again. Clearing discards uploads that were not sent. Cloud history stays.",
      notes: [
        {
          key: "capacity",
          text: "3 uploads held until the archive has space. Raise the archive limit or delete history.",
        },
        { key: "incomplete-upload", text: "1 upload interrupted. CoCode tries again." },
      ],
    });
    const paused = decodeStatus({
      ...checked(),
      availability: { kind: "held", accountId: "account-a", reason: "recovery-hold" },
    });
    expect(
      Page.buildPage(
        account(),
        context({ checks: new Map([[macbook, paused]]) }),
        "memories",
        firstPages,
      ).environments.rows[0]?.local,
    ).toMatchObject({ status: { label: "Sharing paused" }, clearHeld: null });
  });

  it("labels held data of another account and offers no Clear for it", () => {
    const result = decodeStatus({
      ...checked(),
      availability: { kind: "held", accountId: "account-b", reason: "account-switched" },
    });
    expect(
      Page.buildPage(
        account(),
        context({ checks: new Map([[macbook, result]]) }),
        "memories",
        firstPages,
      ).environments.rows[0]?.local,
    ).toMatchObject({
      status: { label: "Holds another account's data" },
      detail:
        "This environment holds local shared data for another account. Open that account's shared context to clear it.",
      clearHeld: null,
    });
  });

  it("says captured uploads wait while capture is paused", () => {
    const result = decodeStatus({
      ...checked(),
      uploads: { pending: 2, rejected: 0, held: [] },
    });
    expect(
      Page.buildPage(
        account({ controls: { ...baseOverview.controls, capturePaused: true } }),
        context({ checks: new Map([[macbook, result]]) }),
        "memories",
        firstPages,
      ).environments.rows[0]?.local,
    ).toMatchObject({
      detail:
        "2 uploads waiting, 0 held, 0 not shared. Capture is paused, so captured uploads wait until it resumes.",
    });
  });

  it("labels an approved import grant Approved and offers to queue its upload again", () => {
    const grant = decodeGrant({
      importGrantId: "grant-a",
      environmentId: "env-a",
      bindingId: "binding-a",
      previewId: "preview-a",
      rootId: "root-a",
      sharedProjectId: "project-a",
      selections: [],
      generation: 1,
      state: "authorized",
      grantedBy: "account-a",
    });
    const rows = (access: "offline" | "settings-access") =>
      Page.buildPage(
        { ...account(), importGrants: [grant] },
        context({ environments: [place(macbook, "MacBook Pro", access)] }),
        "memories",
        firstPages,
      ).imports.grants;
    expect(rows("settings-access")).toMatchObject([
      {
        status: { label: "Approved", tone: "info" },
        retry: {
          name: "Queue upload again: CoCode from MacBook Pro",
          blocked: null,
          intent: {
            kind: "retry-import",
            label: "Queue upload",
            environmentId: "env-a",
            previewId: "preview-a",
            importGrantId: "grant-a",
          },
        },
      },
    ]);
    expect(rows("offline")[0]?.retry?.blocked).toBe(
      "Connect to MacBook Pro from this device first.",
    );
  });

  it("explains uploads that CoCode Connect did not share and leaves out the user's own changes", () => {
    const result = decodeStatus({
      ...checked(),
      uploads: {
        pending: 1,
        rejected: 2,
        held: [],
        rejectedReasons: [{ reason: "grant-mismatch", count: 2 }],
      },
    });
    expect(
      Page.buildPage(
        account(),
        context({ checks: new Map([[macbook, result]]) }),
        "memories",
        firstPages,
      ).environments.rows[0]?.local,
    ).toMatchObject({
      detail: "1 upload waiting, 0 held, 2 not shared.",
      notes: [
        {
          key: "grant-mismatch",
          text: "2 uploads not shared: the import approval no longer matches.",
        },
      ],
    });
  });

  it("marks a forgotten memory and offers Undo forgetting instead of Forget", () => {
    const memory = decodeRecord({
      recordId: "memory-a",
      revision: 3,
      changedAt: 1,
      author: { _tag: "routine", runId: "run-a", claimEpoch: 1 },
      body: {
        _tag: "memory",
        scope: { _tag: "personal" },
        claim: "Use pnpm.",
        basis: "owner-input",
        evidence: [],
      },
    });
    const row = Page.buildPage(
      account(
        {
          suppressions: [
            {
              suppressionId: "suppression-a",
              record: { recordId: "memory-a", revision: 3 },
              units: [],
              claimFingerprint: "a".repeat(64),
              state: "active",
              changedAt: 7,
            },
          ],
        },
        [memory],
      ),
      context(),
      "memories",
      firstPages,
    ).records.rows[0];
    expect(row).toMatchObject({
      kindLabel: "Forgotten memory",
      tone: "warning",
      provenance: "From day dream · Not used automatically",
    });
    expect(row?.more.map((action) => action.intent)).toContainEqual({
      kind: "control",
      label: "Undo forgetting",
      command: {
        _tag: "reverse-suppression",
        suppressionId: "suppression-a",
        expectedChangedAt: 7,
      },
      destructive: false,
    });
    expect(row?.more.some((action) => action.intent.kind === "forget")).toBe(false);

    // Summary overview omits suppressions past 50; recordSuppressions from query(records) still marks the memory forgotten.
    const offWindowSuppression = decodeSuppression({
      suppressionId: "suppression-off-window",
      record: { recordId: "memory-a", revision: 3 },
      units: [],
      claimFingerprint: "a".repeat(64),
      state: "active",
      changedAt: 9,
    });
    const offWindowRow = Page.buildPage(
      {
        ...account({ suppressions: [] }, [memory]),
        recordSuppressions: [offWindowSuppression],
      },
      context(),
      "memories",
      firstPages,
    ).records.rows[0];
    expect(offWindowRow).toMatchObject({
      kindLabel: "Forgotten memory",
      tone: "warning",
      provenance: "From day dream · Not used automatically",
    });
    expect(offWindowRow?.more.map((action) => action.intent)).toContainEqual({
      kind: "control",
      label: "Undo forgetting",
      command: {
        _tag: "reverse-suppression",
        suppressionId: "suppression-off-window",
        expectedChangedAt: 9,
      },
      destructive: false,
    });
    expect(offWindowRow?.more.some((action) => action.intent.kind === "forget")).toBe(false);
  });

  it("labels a selected task from the account controls, whatever the records filter", () => {
    const row = Page.buildPage(
      account({
        links: [link("checkout-a", "active")],
        controls: {
          ...baseOverview.controls,
          workScopeSelections: [
            {
              environmentId: "env-a",
              localProjectId: "checkout-a",
              sharedProjectId: "project-a",
              linkGeneration: 2,
              workScopeId: "work-a",
              label: "Fix relay pool",
              changedAt: 3,
            },
          ],
        },
      }),
      context(),
      "review",
      firstPages,
    ).projects.rows[0]?.links[0];
    expect(row?.state === "active" ? row.workScope.label : null).toBe("Topic: Fix relay pool");
  });

  it("names a progress row by the text of its plan item", () => {
    const routine = { _tag: "routine", runId: "run-a", claimEpoch: 1 } as const;
    const plan = decodeRecord({
      recordId: "plan-a",
      revision: 1,
      changedAt: 1,
      author: routine,
      body: {
        _tag: "accepted-plan",
        sharedProjectId: "project-a",
        items: [{ key: "auth-1", text: "Move sign-in to the new session store" }],
        fromProposal: null,
      },
    });
    const progress = (planItemKey: string) =>
      decodeRecord({
        recordId: `progress-${planItemKey}`,
        revision: 1,
        changedAt: 1,
        author: routine,
        body: {
          _tag: "progress",
          sharedProjectId: "project-a",
          planItemKey,
          state: "done",
          evidenceClass: "observed-check",
          evidence: [],
        },
      });
    const data = account({}, [plan, progress("auth-1"), progress("auth-9")]);
    expect(
      Page.buildPage(data, context(), "plans", firstPages).records.rows.map((row) => row.text),
    ).toEqual([
      "Move sign-in to the new session store",
      "Move sign-in to the new session store: Done",
      "Plan item auth-9: Done",
    ]);
    expect(previewResult({ _tag: "record", record: progress("auth-1") }, data).text).toBe(
      "Move sign-in to the new session store: Done",
    );
  });

  it("names each History row by its memory, says what an undone row means and lists deletions newest first", () => {
    const memory = decodeRecord({
      recordId: "memory-a",
      revision: 3,
      changedAt: 1,
      author: { _tag: "routine", runId: "run-a", claimEpoch: 1 },
      body: {
        _tag: "memory",
        scope: { _tag: "personal" },
        claim: "Use pnpm.",
        basis: "owner-input",
        evidence: [],
      },
    });
    const suppression = (
      suppressionId: string,
      recordId: string,
      state: "active" | "reversed",
      units: ReadonlyArray<{ readonly sourceUnitId: string }> = [
        { sourceUnitId: "unit-a" },
        { sourceUnitId: "unit-b" },
      ],
    ) => ({
      suppressionId,
      record: { recordId, revision: 3 },
      units,
      claimFingerprint: "a".repeat(64),
      state,
      changedAt: 7,
    });
    const history = Page.buildPage(
      account(
        {
          suppressions: [
            suppression("suppression-a", "memory-a", "reversed"),
            suppression("suppression-b", "memory-gone", "active"),
            suppression("suppression-c", "memory-bare", "active", []),
          ],
          deletions: [3, 9].map((changedAt) => ({
            deletionId: `deletion-${changedAt}`,
            scope: { _tag: "account-archive" },
            state: "active-store-removed",
            changedAt,
          })),
        },
        [memory],
      ),
      context(),
      "memories",
      firstPages,
    ).history;
    expect(
      history.suppressions.map(({ title, detail, status, view, undo }) => ({
        title,
        detail,
        status: status.label,
        view: view?.name ?? null,
        undo: undo?.name ?? null,
      })),
    ).toEqual([
      {
        title: "Use pnpm.",
        detail: "Back in automatic use.",
        status: "Forgetting undone",
        view: "View: Use pnpm.",
        undo: null,
      },
      {
        title: "Forgotten memory",
        detail: "It and 2 evidence items are not used in briefs or day dream.",
        status: "Excluded from automatic use",
        view: "View: Forgotten memory",
        undo: "Undo: Forgotten memory",
      },
      {
        title: "Forgotten memory",
        detail: "It is not used in briefs or day dream.",
        status: "Excluded from automatic use",
        view: "View: Forgotten memory",
        undo: "Undo: Forgotten memory",
      },
    ]);
    expect(history.deletions.map((row) => row.key)).toEqual(["deletion-9", "deletion-3"]);
  });

  it("[control:sc-rollout-new-client] SC-ROLLOUT-NEWCLIENT shows unknown sync state and every deletion for an old overview, and counts the deletions that a new overview leaves out", () => {
    const deletions = Array.from({ length: 51 }, (_, index) => ({
      deletionId: `deletion-${index}`,
      scope: { _tag: "account-archive" },
      state: "active-store-removed",
      changedAt: index,
    })) satisfies OverviewInput["deletions"];
    const environments = [
      { environmentId: "env-a", state: "bound", lastSyncedRevision: 42 },
      { environmentId: "env-b", state: "bound", lastSyncedRevision: 40 },
    ] satisfies OverviewInput["environments"];
    const old = Page.buildPage(
      account({ environments, deletions }),
      context({
        environments: [place(macbook, "MacBook Pro"), place(meulyn, "meulyn")],
        projects: [macbook, meulyn].map((environmentId) => ({
          environmentId,
          localProjectId: checkout,
          name: "cocode",
        })),
      }),
      "memories",
      firstPages,
    );
    expect(old.environments.rows.map((row) => [row.sync.kind, row.detail])).toEqual([
      ["unknown", "Check it to see its sync state."],
      ["unknown", "Check it to see its sync state."],
    ]);
    expect([old.history.deletions.length, old.history.moreDeletions]).toEqual([51, null]);
    const capped = Page.buildPage(
      account({ deletions: deletions.slice(0, 50), omitted: { deletions: 7 } }),
      context(),
      "memories",
      firstPages,
    ).history;
    expect([capped.deletions.length, capped.moreDeletions]).toEqual([
      50,
      "7 older deletions are not shown.",
    ]);
  });

  it("[control:sc-cap-reach] SCP-CAP-REACH keeps every control list item reachable past the overview cap of 50", () => {
    const count = 51;
    const ids = Array.from({ length: count }, (_, index) => index);
    const page = Page.buildPage(
      account({
        links: ids.map((index) => link(`checkout-${index}`, "active")),
        pendingRequests: ids.map((index) =>
          request(
            {
              _tag: "set-capture",
              target: { _tag: "account" },
              enabled: index % 2 === 0,
            },
            `request-${index}`,
          ),
        ),
        suppressions: ids.map((index) => ({
          suppressionId: `suppression-${index}`,
          record: { recordId: `memory-${index}`, revision: 1 },
          units: [],
          claimFingerprint: "a".repeat(64),
          state: "active",
          changedAt: index,
        })),
        controls: {
          ...baseOverview.controls,
          exposures: ids.map((index) => ({
            target: { _tag: "thread", environmentId: "env-a", threadId: `thread-${index}` },
            enabled: true,
            changedAt: index,
          })),
          providerRoots: ids.map((index) => ({
            ...activeRoot,
            rootId: `root-${index}`,
            canonicalPath: `/Users/alex/root-${index}`,
          })),
        },
      }),
      context(),
      "memories",
      firstPages,
    );
    expect([
      page.projects.rows[0]?.links.filter((row) => row.state === "active").length,
      page.attention.requests.filter((row) => row.approve !== null).length,
      page.history.suppressions.filter((row) => row.undo !== null).length,
      page.destinations.rows.length,
      page.imports.folders.filter((row) => row.revoke !== null).length,
    ]).toEqual([count, count, count, count, count]);
  });

  it("shows an agent request that replaces a memory as a replacement with a review of that memory", () => {
    const row = Page.buildPage(
      account({
        pendingRequests: [
          request({
            _tag: "correct-memory",
            scope: { _tag: "personal" },
            statement: "Use vp, not pnpm.",
            supersedes: { recordId: "memory-a", revision: 2 },
          }),
        ],
      }),
      context(),
      "memories",
      firstPages,
    ).attention.requests[0];
    expect(row).toMatchObject({
      title: "Replace memory",
      description:
        "Replace a memory for Personal with “Use vp, not pnpm.”. Review the memory it replaces before you approve.",
      approve: null,
      review: { intent: { kind: "query", query: { _tag: "record", recordId: "memory-a" } } },
    });
    const intent = row?.review?.intent;
    if (intent?.kind !== "query" || intent.request === undefined)
      throw new Error("Expected a reviewed request");
    const replaced = decodeRecord({
      recordId: "memory-a",
      revision: 2,
      changedAt: 1,
      author: { _tag: "routine", runId: "run-a", claimEpoch: 1 },
      body: {
        _tag: "memory",
        scope: { _tag: "personal" },
        claim: "Use pnpm.",
        basis: "owner-input",
        evidence: [],
      },
    });
    expect(
      previewResult({ _tag: "record", record: replaced }, account(), intent.request).confirm,
    ).toMatchObject({
      kind: "control",
      command: { _tag: "decide-control-request", requestId: "request-a", decision: "accept" },
    });
  });

  it("[control:sc-copy-your-memory] SCP-COPY-1 adds a memory as a correction and labels that row Your memory", () => {
    const correction = decodeRecord({
      recordId: "correction-a",
      revision: 1,
      changedAt: 1,
      author: { _tag: "user", accountId: "account-a" },
      body: {
        _tag: "correction",
        scope: { _tag: "personal" },
        statement: "Run vp check before pushing.",
        supersedes: null,
      },
    });
    const page = Page.buildPage(account({}, [correction]), context(), "memories", firstPages);
    const add = page.records.addMemory;
    if (add.kind !== "form") throw new Error("Add memory is not a form");
    expect(add.label).toBe("Add memory");
    expect(buildControl(add.form, { statement: "Run vp check.", scope: "personal" })).toMatchObject(
      {
        _tag: "Success",
        success: {
          _tag: "correct-memory",
          scope: { _tag: "personal" },
          statement: "Run vp check.",
          supersedes: null,
        },
      },
    );
    expect(page.records.rows[0]).toMatchObject({
      kind: "correction",
      kindLabel: "Your memory",
      provenance: "Added by you",
    });
  });

  it("[control:sc-a11y-row-names] SCP-A11Y-2 gives every repeated control a name that includes its row", () => {
    const data: SharedContextAccountData = {
      ...account(
        {
          links: [link("checkout-a", "active"), link("checkout-b", "active")],
          pendingRequests: [
            ...["Use pnpm for installs.", "Use vp for checks."].map((statement, index) =>
              request(
                {
                  _tag: "correct-memory",
                  scope: { _tag: "personal" },
                  statement,
                  supersedes: null,
                },
                `request-memory-${index}`,
              ),
            ),
            ...(["accept", "reject"] as const).map((decision) =>
              request(
                {
                  _tag: "decide-proposal",
                  proposal: { recordId: "proposal-a", revision: 1 },
                  sharedProjectId: "project-a",
                  decision,
                },
                `request-${decision}`,
              ),
            ),
          ],
          controls: {
            ...baseOverview.controls,
            providerRoots: [activeRoot, { ...activeRoot, rootId: "root-b", originLabel: "Codex" }],
            exposures: [
              {
                target: { _tag: "thread", environmentId: "env-a", threadId: "thread-a" },
                enabled: true,
                changedAt: 1,
              },
              {
                target: { _tag: "thread", environmentId: "env-a", threadId: "thread-b" },
                enabled: false,
                changedAt: 1,
              },
            ],
          },
        },
        [reviewItem("review-a", "Use pnpm."), reviewItem("review-b", "Use vp.")],
      ),
      nextRecords: RecordId.make("review-z"),
      importGrants: [
        decodeGrant({
          importGrantId: "grant-a",
          environmentId: "env-a",
          bindingId: "binding-a",
          previewId: "preview-a",
          rootId: "root-a",
          sharedProjectId: "project-a",
          selections: [],
          generation: 1,
          state: "uploaded",
          grantedBy: "account-a",
        }),
      ],
    };
    const page = Page.buildPage(
      data,
      context({
        projects: [
          { environmentId: macbook, localProjectId: checkout, name: "cocode" },
          { environmentId: macbook, localProjectId: ProjectId.make("checkout-b"), name: "relay" },
        ],
      }),
      "review",
      laterPages,
    );
    const project = page.projects.rows[0];
    const links = project?.links.flatMap((row) =>
      row.state === "active"
        ? [row.capture.name, row.unlink.name, row.workScope.choose.name, row.moreName]
        : [],
    );
    const requests = page.attention.requests.flatMap((row) => [
      row.reject.name,
      ...(row.review === null ? [] : [row.review.name]),
      ...(row.approve === null ? [] : [row.approve.name]),
    ]);
    const names = [
      ...requests,
      ...page.records.rows.flatMap((row) => [
        row.moreName,
        ...row.decisions.map((action) => action.name),
        ...row.more.map((action) => action.name),
      ]),
      ...(links ?? []),
      project?.addMemory.name,
      project?.deleteHistory.name,
      project?.moreName,
      ...page.destinations.rows.map((row) => row.sharing.name),
      ...page.imports.folders.flatMap((row) => [row.review?.name, row.revoke?.name, row.moreName]),
      page.records.paging?.first?.name,
      page.records.paging?.next?.name,
      page.imports.paging?.first?.name,
    ];
    expect(names).not.toContain(undefined);
    expect(new Set(names).size).toBe(names.length);
    expect(links?.[0]).toBe("Capture for cocode on MacBook Pro");
    expect(page.destinations.rows[0]?.sharing.name).toBe(
      "Sharing for “Fix relay 1102” on MacBook Pro",
    );
    expect(page.records.rows[0]?.decisions[0]?.name).toBe("Accept: Use pnpm.");
    expect(requests.slice(0, 2)).toEqual([
      "Reject: Add memory · Save this memory for Personal: Use pnpm for installs.",
      "Approve: Add memory · Save this memory for Personal: Use pnpm for installs.",
    ]);
  });

  it.each([
    { kinds: ["review-item", "plan-proposal"], filter: "review" },
    {
      kinds: ["accepted-plan", "plan-proposal", "progress", "working-snapshot"],
      filter: "plans",
    },
    { kinds: SharedRecordKind.literals, filter: "all" },
    { kinds: ["accepted-plan"], filter: "all" },
  ] as const)(
    "SCP-FILTER-1 names the loaded kinds $kinds as the $filter filter on every client",
    ({ kinds, filter }) => {
      expect(Page.loadedFilter(kinds)).toBe(filter);
    },
  );

  it("offers First on every later page, also an empty one, and no pager on a single first page", () => {
    const later = Page.buildPage(account(), context(), "memories", laterPages);
    expect([later.records.paging, later.records.empty, later.imports.paging]).toEqual([
      { first: { label: "First", name: "First page of memories and plans" }, next: null },
      "No records on this page.",
      { first: { label: "First", name: "First page of imports" }, next: null },
    ]);
    const first = Page.buildPage(
      { ...account(), nextRecords: RecordId.make("record-9") },
      context(),
      "memories",
      firstPages,
    );
    expect([first.records.paging, first.imports.paging]).toEqual([
      {
        first: null,
        next: { label: "Next", name: "Next page of memories and plans", after: "record-9" },
      },
      null,
    ]);
  });

  it("[control:sc-perf-capped-chooser] SCP-PERF-2 caps destination choices with scheduled tasks first, groups them by environment, marks threads in a linked project on by default and keeps other threads and scheduled tasks off until the owner turns sharing on", () => {
    const threads = Array.from({ length: 611 }, (_, index) => ({
      target: {
        _tag: "thread",
        environmentId: macbook,
        threadId: ThreadId.make(`thread-${index}`),
      } satisfies ExposureTarget,
      title: `Thread ${index}`,
      localProjectId: index === 3 ? ProjectId.make("checkout-unlinked") : checkout,
    }));
    const tasks = ["Nightly dependency audit", "Release notes draft"].map((title, index) => ({
      target: {
        _tag: "scheduled-task",
        environmentId: meulyn,
        scheduledTaskId: ScheduledTaskId.make(`task-${index}`),
      } satisfies ExposureTarget,
      title,
      localProjectId: null,
    }));
    const input = {
      candidates: [...threads, ...tasks],
      links: account({
        links: [link("checkout-a", "active"), link("checkout-unlinked", "unlinked")],
      }).overview.links,
      environments: [place(macbook, "MacBook Pro"), place(meulyn, "meulyn", "offline")],
      accountEnvironments: account({
        environments: [
          { environmentId: "env-a", state: "bound", lastSyncedRevision: 42 },
          { environmentId: "env-b", state: "bound", lastSyncedRevision: 42 },
        ],
      }).overview.environments,
      exposures: [
        decodeExposure({
          target: { _tag: "thread", environmentId: "env-a", threadId: "thread-1" },
          enabled: true,
          changedAt: 1,
        }),
        decodeExposure({
          target: { _tag: "thread", environmentId: "env-a", threadId: "thread-2" },
          enabled: false,
          changedAt: 1,
        }),
      ],
      cap: Page.DESTINATION_CHOICE_CAP,
    };
    const all = Page.chooseDestinations({ ...input, query: "" });
    expect(all.groups.map((group) => [group.label, group.options.length])).toEqual([
      ["meulyn", 2],
      ["MacBook Pro", Page.DESTINATION_CHOICE_CAP - 2],
    ]);
    expect(all.more).toBe(`${613 - Page.DESTINATION_CHOICE_CAP} more. Search to narrow the list.`);
    expect(all.groups[1]?.options.slice(0, 4)).toMatchObject([
      {
        label: "Thread 0",
        status: { label: "On by default for your own turns, off in guest-shared threads" },
        sharing: {
          checked: true,
          intent: { label: "Turn sharing off", command: { _tag: "set-exposure", enabled: false } },
        },
      },
      {
        label: "Thread 1",
        status: { label: "Sharing on" },
        sharing: { checked: true, intent: { command: { _tag: "set-exposure", enabled: false } } },
      },
      {
        label: "Thread 2",
        status: { label: "Sharing off" },
        sharing: {
          checked: false,
          intent: {
            kind: "control",
            label: "Turn sharing on",
            command: { _tag: "set-exposure", enabled: true },
            confirmation:
              "Turn sharing on for “Thread 2” on MacBook Pro? It receives eligible shared context while its project is linked.",
          },
        },
      },
      {
        label: "Thread 3",
        status: { label: "Not shared · project not linked" },
        sharing: {
          checked: false,
          intent: {
            kind: "control",
            label: "Turn sharing on",
            command: { _tag: "set-exposure", enabled: true },
            confirmation:
              "Turn sharing on for “Thread 3” on MacBook Pro? It receives shared context only after you link its project.",
          },
        },
      },
    ]);
    expect(all.groups[1]?.options[0]?.sharing.intent).not.toHaveProperty("confirmation");
    expect(all.groups[1]?.options[1]?.sharing.intent).not.toHaveProperty("confirmation");
    const audit = Page.chooseDestinations({ ...input, query: " AUDIT " });
    expect(audit).toMatchObject({
      groups: [
        {
          label: "meulyn",
          options: [
            {
              label: "Nightly dependency audit",
              kindLabel: "Scheduled task",
              status: { label: "Not shared" },
              sharing: {
                checked: false,
                intent: {
                  command: { _tag: "set-exposure", enabled: true },
                  confirmation:
                    "Turn sharing on for “Nightly dependency audit” on meulyn? It receives eligible shared context while its project is linked.",
                },
              },
            },
          ],
        },
      ],
      more: null,
      empty: null,
    });
    expect(Page.chooseDestinations({ ...input, query: "zzz" })).toEqual({
      groups: [],
      more: null,
      empty: "No thread or scheduled task matches “zzz”.",
    });
    const granted = Page.buildPage(
      account({
        links: [link("checkout-a", "active"), link("checkout-unlinked", "unlinked")],
        controls: {
          ...baseOverview.controls,
          exposures: ["thread-1", "thread-3"].map((threadId) => ({
            target: { _tag: "thread", environmentId: "env-a", threadId },
            enabled: true,
            changedAt: 1,
          })),
        },
      }),
      context({
        destination: (target) =>
          threads.find(
            (thread) => target._tag === "thread" && thread.target.threadId === target.threadId,
          ) ?? null,
      }),
      "memories",
      firstPages,
    ).destinations.rows;
    expect(granted.map((row) => row.status)).toEqual([
      { label: "Sharing on", tone: "success" },
      { label: "Sharing on · project not linked", tone: "warning" },
    ]);
  });

  it("SCP-OFFLINE-1 names environments that are not connected when the destination chooser has nothing to list", () => {
    const input = { candidates: [], links: [], exposures: [], query: "", cap: 50 };
    const both = account({
      environments: [
        { environmentId: "env-a", state: "bound", lastSyncedRevision: 42 },
        { environmentId: "env-b", state: "bound", lastSyncedRevision: 42 },
      ],
    }).overview.environments;
    expect(
      [
        [place(macbook, "MacBook Pro"), place(meulyn, "meulyn", "offline")],
        [place(macbook, "MacBook Pro", "offline"), place(meulyn, "meulyn", "offline")],
        [],
      ].map(
        (environments) =>
          Page.chooseDestinations({
            ...input,
            environments,
            accountEnvironments: environments.length === 0 ? [] : both,
          }).empty,
      ),
    ).toEqual([
      "No threads or scheduled tasks yet. Not connected from this device: meulyn.",
      "Connect to an environment from this device to list its threads and scheduled tasks. Not connected from this device: MacBook Pro, meulyn.",
      "Link an environment to your account first.",
    ]);
  });

  it("[control:sco-s2-capture-confirmation] gates thread capture on relay capability and confirms local stop only from matching environment, binding, account and revision", () => {
    const envA = decodeEnvironmentId("env-a");
    const envB = decodeEnvironmentId("env-b");
    const threadA = decodeThreadId("thread-shared-id");
    const projectA = decodeProjectId("checkout-a");
    const now = DateTime.makeUnsafe("2026-11-30T12:00:00.000Z");

    const oldRelayOverview = account({
      capabilities: { summary: true, suppressionPages: true },
    }).overview;
    expect(
      Page.threadCaptureState({
        overview: oldRelayOverview,
        thread: { environmentId: envA, threadId: threadA },
        status: null,
      }),
    ).toEqual({ kind: "unsupported" });

    const excludedOverview = account({
      capabilities: { summary: true, suppressionPages: true, threadCaptureExclusion: true },
      environments: [
        { environmentId: "env-a", state: "bound", bindingId: "bind-a2", lastSyncedRevision: 45 },
        { environmentId: "env-b", state: "bound", bindingId: "bind-b1", lastSyncedRevision: 45 },
      ],
      excludedThreads: [{ environmentId: "env-a", threadId: "thread-shared-id", excludedAt: 45 }],
    }).overview;

    // Same threadId on envB stays enabled ("on"), while envA is excluded ("off").
    expect(
      Page.threadCaptureState({
        overview: excludedOverview,
        thread: { environmentId: envB, threadId: threadA },
        status: null,
      }),
    ).toEqual({ kind: "on" });

    const oldServerStatus = decodeStatus({
      projectId: "checkout-a",
      localProjects: [],
      distillOffers: [],
      availability: {
        kind: "active",
        accountId: "account-a",
        mode: "current",
        lastSyncedRevision: 45,
      },
      link: { kind: "linked", sharedProjectId: "project-a", captureEnabled: true },
      uploads: { pending: 0, rejected: 0, held: [] },
    });
    const staleStatus = decodeStatus({
      ...oldServerStatus,
      threadCapture: {
        threadId: "thread-shared-id",
        excluded: true,
        appliedAt: 44,
        bindingId: "bind-a2",
      },
    });
    const wrongAccountStatus = decodeStatus({
      ...oldServerStatus,
      availability: {
        kind: "active",
        accountId: "account-other",
        mode: "current",
        lastSyncedRevision: 45,
      },
      threadCapture: {
        threadId: "thread-shared-id",
        excluded: true,
        appliedAt: 45,
        bindingId: "bind-a2",
      },
    });
    const unattestedBindingStatus = decodeStatus({
      ...oldServerStatus,
      threadCapture: { threadId: "thread-shared-id", excluded: true, appliedAt: 45 },
    });
    const wrongBindingStatus = decodeStatus({
      ...oldServerStatus,
      threadCapture: {
        threadId: "thread-shared-id",
        excluded: true,
        appliedAt: 45,
        bindingId: "bind-a1-old",
      },
    });
    const currentStatus = decodeStatus({
      ...oldServerStatus,
      threadCapture: {
        threadId: "thread-shared-id",
        excluded: true,
        appliedAt: 45,
        bindingId: "bind-a2",
      },
    });

    expect(
      Page.threadCaptureState({
        overview: excludedOverview,
        thread: { environmentId: envA, threadId: threadA },
        status: oldServerStatus,
      }),
    ).toEqual({ kind: "off", local: "unconfirmed" });
    expect(
      Page.threadCaptureState({
        overview: excludedOverview,
        thread: { environmentId: envA, threadId: threadA },
        status: staleStatus,
      }),
    ).toEqual({ kind: "off", local: "unconfirmed" });
    expect(
      Page.threadCaptureState({
        overview: excludedOverview,
        thread: { environmentId: envA, threadId: threadA },
        status: wrongAccountStatus,
      }),
    ).toEqual({ kind: "off", local: "unconfirmed" });
    // Missing or mismatched server-attested bindingId cannot confirm even if caller passes overview bindingId.
    expect(
      Page.threadCaptureState({
        overview: excludedOverview,
        thread: { environmentId: envA, threadId: threadA },
        status: unattestedBindingStatus,
        bindingId: "bind-a2",
      }),
    ).toEqual({ kind: "off", local: "unconfirmed" });
    expect(
      Page.threadCaptureState({
        overview: excludedOverview,
        thread: { environmentId: envA, threadId: threadA },
        status: wrongBindingStatus,
        bindingId: "bind-a2",
      }),
    ).toEqual({ kind: "off", local: "unconfirmed" });
    expect(
      Page.threadCaptureState({
        overview: excludedOverview,
        thread: { environmentId: envA, threadId: threadA },
        status: currentStatus,
        bindingId: "bind-a1-old",
      }),
    ).toEqual({ kind: "off", local: "unconfirmed" });
    expect(
      Page.threadCaptureState({
        overview: excludedOverview,
        thread: { environmentId: envA, threadId: threadA },
        status: currentStatus,
      }),
    ).toEqual({ kind: "off", local: "confirmed" });

    // Flag rollback (capability omitted while exclusion remains enforced): status stays off and toggle hides.
    const rolledBackOverview = account({
      capabilities: { summary: true, suppressionPages: true },
      environments: [
        { environmentId: "env-a", state: "bound", bindingId: "bind-a2", lastSyncedRevision: 45 },
      ],
      links: [{ ...link("checkout-a", "active"), captureEnabled: true }],
      excludedThreads: [{ environmentId: "env-a", threadId: "thread-shared-id", excludedAt: 45 }],
    }).overview;
    expect(
      Page.threadCaptureState({
        overview: rolledBackOverview,
        thread: { environmentId: envA, threadId: threadA },
        status: currentStatus,
      }),
    ).toEqual({ kind: "off", local: "confirmed" });
    const controlsRolledBack = Page.threadControls({
      account: {
        kind: "ready",
        session: createManagedRelaySession({
          accountId: "account-a",
          readClerkToken: () => Promise.resolve(null),
        }),
        sessionKey: "session-1",
        partition: { relayOrigin: "https://relay.example.test", sessionEpoch: 1 },
        overview: rolledBackOverview,
        checkedAt: now,
        refreshing: false,
        refreshError: null,
        pending: false,
      },
      thread: {
        environmentId: envA,
        threadId: threadA,
        projectId: projectA,
        guestShareExpiresAt: null,
      },
      environments: [place(envA, "MacBook Pro")],
      status: currentStatus,
      now,
    });
    expect(controlsRolledBack.status.label).toBe("Capture off for this thread");
    expect(controlsRolledBack.capture).toBeNull();

    const readyOldRelay: Extract<SharedContextAccountOverview, { kind: "ready" }> = {
      kind: "ready",
      session: createManagedRelaySession({
        accountId: "account-a",
        readClerkToken: () => Promise.resolve(null),
      }),
      sessionKey: "session-1",
      partition: { relayOrigin: "https://relay.example.test", sessionEpoch: 1 },
      overview: oldRelayOverview,
      checkedAt: now,
      refreshing: false,
      refreshError: null,
      pending: false,
    };
    const controlsOldRelay = Page.threadControls({
      account: readyOldRelay,
      thread: {
        environmentId: envA,
        threadId: threadA,
        projectId: projectA,
        guestShareExpiresAt: null,
      },
      environments: [place(envA, "MacBook Pro")],
      status: currentStatus,
      now,
    });
    expect(controlsOldRelay.capture).toBeNull();
  });

  it("[control:sco-s2-inherited-capture] separates account/link pause from thread exclusion and keeps brief delivery independent", () => {
    const envA = decodeEnvironmentId("env-a");
    const projectA = decodeProjectId("checkout-a");
    const threadA = decodeThreadId("thread-1");
    const now = DateTime.makeUnsafe("2026-11-30T12:00:00.000Z");
    const session = createManagedRelaySession({
      accountId: "account-a",
      readClerkToken: () => Promise.resolve(null),
    });

    const pausedLinkExcludedThread = account({
      capabilities: { summary: true, suppressionPages: true, threadCaptureExclusion: true },
      controls: {
        ...baseOverview.controls,
        capturePaused: false,
      },
      links: [{ ...link("checkout-a", "active"), captureEnabled: false }],
      excludedThreads: [{ environmentId: "env-a", threadId: "thread-1", excludedAt: 10 }],
    });
    const ready: Extract<SharedContextAccountOverview, { kind: "ready" }> = {
      kind: "ready",
      session,
      sessionKey: "s1",
      partition: { relayOrigin: "https://relay.example.test", sessionEpoch: 1 },
      overview: pausedLinkExcludedThread.overview,
      checkedAt: now,
      refreshing: false,
      refreshError: null,
      pending: false,
    };

    const controls = Page.threadControls({
      account: ready,
      thread: {
        environmentId: envA,
        threadId: threadA,
        projectId: projectA,
        guestShareExpiresAt: null,
      },
      environments: [place(envA, "MacBook Pro")],
      status: null,
      now,
    });
    expect(controls.status.label).toBe("Thread excluded · project capture off");
    expect(controls.capture?.checked).toBe(false);
    // Re-enabling changes ONLY thread policy, not project link capture or brief delivery.
    expect(controls.capture?.intent).toMatchObject({
      kind: "control",
      command: {
        _tag: "set-thread-capture",
        environmentId: "env-a",
        threadId: "thread-1",
        enabled: true,
      },
    });
    // Delivery toggle acts independently via set-exposure.
    expect(controls.delivery?.checked).toBe(true);
    expect(controls.delivery?.intent).toMatchObject({
      kind: "control",
      command: {
        _tag: "set-exposure",
        target: { _tag: "thread", environmentId: "env-a", threadId: "thread-1" },
        enabled: false,
      },
    });

    // When thread is allowed while account capture is paused, capture remains effectively paused.
    const accountPausedAllowedThread: Extract<SharedContextAccountOverview, { kind: "ready" }> = {
      ...ready,
      overview: account({
        capabilities: { summary: true, suppressionPages: true, threadCaptureExclusion: true },
        controls: { ...baseOverview.controls, capturePaused: true },
        links: [{ ...link("checkout-a", "active"), captureEnabled: true }],
        excludedThreads: [],
      }).overview,
    };
    const pausedControls = Page.threadControls({
      account: accountPausedAllowedThread,
      thread: {
        environmentId: envA,
        threadId: threadA,
        projectId: projectA,
        guestShareExpiresAt: null,
      },
      environments: [place(envA, "MacBook Pro")],
      status: null,
      now,
    });
    expect(pausedControls.status.label).toBe("Account capture paused");
    expect(pausedControls.capture?.checked).toBe(true);
    expect(pausedControls.capture?.note).toContain("paused for the whole account");
  });

  it("[control:sco-s2-guest-expiry] computes guest share activity at exact expiry, renewal, revocation, legacy shell and owner opt-in", () => {
    const envA = decodeEnvironmentId("env-a");
    const projectA = decodeProjectId("checkout-a");
    const threadA = decodeThreadId("thread-guest");
    const expiresAt = "2026-11-30T12:05:00.000Z";
    const before = DateTime.makeUnsafe("2026-11-30T12:04:59.000Z");
    const exact = DateTime.makeUnsafe("2026-11-30T12:05:00.000Z");
    const session = createManagedRelaySession({
      accountId: "account-a",
      readClerkToken: () => Promise.resolve(null),
    });
    const baseReady: Extract<SharedContextAccountOverview, { kind: "ready" }> = {
      kind: "ready",
      session,
      sessionKey: "s1",
      partition: { relayOrigin: "https://relay.example.test", sessionEpoch: 1 },
      overview: account({
        capabilities: { summary: true, suppressionPages: true, threadCaptureExclusion: true },
        links: [{ ...link("checkout-a", "active"), captureEnabled: true }],
      }).overview,
      checkedAt: before,
      refreshing: false,
      refreshError: null,
      pending: false,
    };

    expect(Page.isGuestShareActive(expiresAt, before)).toBe("active");
    expect(Page.guestShareRemainingMs(expiresAt, before)).toBe(1000);
    expect(Page.isGuestShareActive(expiresAt, exact)).toBe("inactive");
    expect(Page.guestShareRemainingMs(expiresAt, exact)).toBeNull();
    expect(Page.isGuestShareActive(null, before)).toBe("inactive");
    expect(Page.isGuestShareActive(undefined, before)).toBe("unknown");

    // Active guest share with owner opt-in OFF: shows notice and defaults brief delivery OFF.
    const activeGuest = Page.threadControls({
      account: baseReady,
      thread: {
        environmentId: envA,
        threadId: threadA,
        projectId: projectA,
        guestShareExpiresAt: expiresAt,
      },
      environments: [place(envA, "MacBook Pro")],
      status: null,
      now: before,
    });
    expect(activeGuest.guestNotice).toBe(Page.THREAD_CAPTURE_COPY.guest);
    expect(activeGuest.delivery?.checked).toBe(false);

    // At exact expiry: notice clears and default delivery returns ON.
    const expiredGuest = Page.threadControls({
      account: baseReady,
      thread: {
        environmentId: envA,
        threadId: threadA,
        projectId: projectA,
        guestShareExpiresAt: expiresAt,
      },
      environments: [place(envA, "MacBook Pro")],
      status: null,
      now: exact,
    });
    expect(expiredGuest.guestNotice).toBeNull();
    expect(expiredGuest.delivery?.checked).toBe(true);

    // Legacy shell (missing guestShareExpiresAt): unknown, never fabricates guest notice.
    const legacyShell = Page.threadControls({
      account: baseReady,
      thread: {
        environmentId: envA,
        threadId: threadA,
        projectId: projectA,
        guestShareExpiresAt: undefined,
      },
      environments: [place(envA, "MacBook Pro")],
      status: null,
      now: before,
    });
    expect(legacyShell.guestShare).toBe("unknown");
    expect(legacyShell.guestNotice).toBeNull();

    // Positive control: active guest share with explicit owner opt-in ON keeps notice and delivery ON.
    const optedInReady: Extract<SharedContextAccountOverview, { kind: "ready" }> = {
      ...baseReady,
      overview: account({
        capabilities: { summary: true, suppressionPages: true, threadCaptureExclusion: true },
        links: [{ ...link("checkout-a", "active"), captureEnabled: true }],
        controls: {
          ...baseOverview.controls,
          exposures: [
            {
              target: { _tag: "thread", environmentId: "env-a", threadId: "thread-guest" },
              enabled: true,
              changedAt: 5,
            },
          ],
        },
      }).overview,
    };
    const optedIn = Page.threadControls({
      account: optedInReady,
      thread: {
        environmentId: envA,
        threadId: threadA,
        projectId: projectA,
        guestShareExpiresAt: expiresAt,
      },
      environments: [place(envA, "MacBook Pro")],
      status: null,
      now: before,
    });
    expect(optedIn.guestNotice).toBe(Page.THREAD_CAPTURE_COPY.guest);
    expect(optedIn.delivery?.checked).toBe(true);
  });

  it("[control:sco-s2-localdelete-unknown] [control:sco-s2-localdelete-target] shows neutral disclosure when unverified or cross-account and preserves exact multi-project deletion scopes", () => {
    const envA = decodeEnvironmentId("env-a");
    const threadTarget: Page.LocalDeletionTarget = {
      kind: "thread",
      environmentId: envA,
      threadId: decodeThreadId("thread-1"),
    };
    const projectTarget: Page.LocalDeletionTarget = {
      kind: "project",
      environmentId: envA,
      projectId: decodeProjectId("checkout-a"),
    };
    const activeAccount = decodeAccountId("account-1");

    // Unavailable RPC / permission denied -> neutral disclosure.
    expect(
      Page.localDeletionNotice(threadTarget, { kind: "unavailable" }, activeAccount).kind,
    ).toBe("neutral");
    // Legacy server (no verified field) or behind cache (verified: false) -> neutral disclosure.
    expect(
      Page.localDeletionNotice(
        threadTarget,
        { kind: "answered", result: decodeLocalDeletion({ kind: "no-shared-history" }) },
        activeAccount,
      ).kind,
    ).toBe("neutral");
    expect(
      Page.localDeletionNotice(
        threadTarget,
        {
          kind: "answered",
          result: decodeLocalDeletion({
            kind: "no-shared-history",
            verified: false,
            accountId: "account-1",
          }),
        },
        activeAccount,
      ).kind,
    ).toBe("neutral");
    // Cross-account answer -> neutral disclosure (never hides notice or offers wrong account's scope).
    expect(
      Page.localDeletionNotice(
        projectTarget,
        {
          kind: "answered",
          result: decodeLocalDeletion({
            kind: "no-shared-history",
            verified: true,
            accountId: "account-other",
          }),
        },
        activeAccount,
      ).kind,
    ).toBe("neutral");
    expect(
      Page.localDeletionNotice(
        projectTarget,
        {
          kind: "answered",
          result: decodeLocalDeletion({
            kind: "shared-history-retained",
            deletionControl: "account-controls",
            accountId: "account-other",
            projects: [{ sharedProjectId: "sp-other", sourceUnits: 2 }],
          }),
        },
        activeAccount,
      ).kind,
    ).toBe("neutral");

    // Legacy server omitting accountId on retained reply -> neutral (cannot target colliding IDs in active account).
    expect(
      Page.localDeletionNotice(
        projectTarget,
        {
          kind: "answered",
          result: decodeLocalDeletion({
            kind: "shared-history-retained",
            deletionControl: "account-controls",
            projects: [{ sharedProjectId: "sp-legacy-ambiguous", sourceUnits: 2 }],
          }),
        },
        activeAccount,
      ).kind,
    ).toBe("neutral");

    // Authoritative verified zero for active account -> no notice.
    expect(
      Page.localDeletionNotice(
        threadTarget,
        {
          kind: "answered",
          result: decodeLocalDeletion({
            kind: "no-shared-history",
            verified: true,
            accountId: "account-1",
          }),
        },
        activeAccount,
      ),
    ).toEqual({ kind: "none" });

    // Multi-project retained history returns every affected shared-project scope.
    expect(
      Page.localDeletionNotice(
        projectTarget,
        {
          kind: "answered",
          result: decodeLocalDeletion({
            kind: "shared-history-retained",
            deletionControl: "account-controls",
            accountId: "account-1",
            projects: [
              { sharedProjectId: "sp-1", sourceUnits: 3 },
              { sharedProjectId: "sp-2", sourceUnits: 1 },
            ],
          }),
        },
        activeAccount,
      ),
    ).toEqual({
      kind: "retained",
      text: "This shared history stays in your account archive.",
      deleteHistory: [
        { _tag: "shared-project", sharedProjectId: "sp-1" },
        { _tag: "shared-project", sharedProjectId: "sp-2" },
      ],
    });
  });

  it("[control:sco-s2-focus-handoff] [control:scp-vocab-client] partitions all 9 sections across 3 views, enforces one-shot session-scoped focus handoff, and replaces work-scope Task with Topic", () => {
    expect(Page.EVERY_SECTION_IN_ONE_VIEW).toBe(true);
    expect(Page.PAGE_VIEW_ORDER).toEqual(["overview", "sources", "devices"]);
    expect(Page.sectionView("records")).toBe("overview");
    expect(Page.sectionView("dayDream")).toBe("sources");
    expect(Page.sectionView("history")).toBe("devices");
    expect(Page.sectionForTargetId(Page.SECTION_IDS.history)).toEqual({
      view: "devices",
      section: "history",
    });

    // Superseding handoffs, cancellation, one-shot consumption and cross-account isolation.
    Page.clearFocus();
    Page.requestFocus({ view: "sources", section: "dayDream", sessionKey: "s1" });
    Page.requestFocus({ view: "devices", section: "history", sessionKey: "s1" });
    expect(Page.consumeFocus("s2")).toBeNull();
    expect(Page.consumeFocus("s1")).toBeNull();

    Page.requestFocus({ view: "devices", section: "history", sessionKey: "s1" });
    Page.clearFocus();
    expect(Page.consumeFocus("s1")).toBeNull();

    Page.requestFocus({ view: "sources", section: "projects", sessionKey: "s1" });
    expect(Page.peekFocus("s2")).toBeNull();
    expect(Page.peekFocus("s1")).toEqual({
      view: "sources",
      section: "projects",
      sessionKey: "s1",
    });
    expect(Page.consumeFocus("s1")).toEqual({
      view: "sources",
      section: "projects",
      sessionKey: "s1",
    });
    expect(Page.peekFocus("s1")).toBeNull();
    expect(Page.consumeFocus("s1")).toBeNull();

    // Search entries cover every section across all 3 views.
    const entries = Page.searchEntries();
    expect(entries.map((entry) => entry.focus.section).sort()).toEqual(
      [...Page.SECTION_ORDER].sort(),
    );

    // Rename action is gated on capabilities.renameSharedProject.
    const withoutRename = Page.buildView({
      view: "sources",
      data: account({ capabilities: { summary: true, suppressionPages: true } }),
      context: context(),
      filter: "all",
      lists: firstPages,
    });
    if (withoutRename.body.view !== "sources") throw new Error("Expected sources view");
    expect(withoutRename.body.projects.rows[0]?.rename).toBeNull();

    const withRename = Page.buildView({
      view: "sources",
      data: account({
        capabilities: { summary: true, suppressionPages: true, renameSharedProject: true },
      }),
      context: context(),
      filter: "all",
      lists: firstPages,
    });
    if (withRename.body.view !== "sources") throw new Error("Expected sources view");
    const renameAction = withRename.body.projects.rows[0]?.rename;
    expect(renameAction?.intent.kind).toBe("form");
    if (renameAction?.intent.kind === "form") {
      expect(buildControl(renameAction.intent.form, { name: "New Name" })).toMatchObject({
        _tag: "Success",
        success: {
          _tag: "rename-shared-project",
          sharedProjectId: "project-a",
          name: "New Name",
        },
      });
    }

    // Vocabulary check: all 8 terms defined and no work-scope copy says "Task".
    expect(Object.keys(Page.VOCABULARY).sort()).toEqual([
      "briefDelivery",
      "capture",
      "dayDream",
      "memory",
      "sharedContext",
      "suggestion",
      "topic",
      "yourMemory",
    ]);
    const activeRow = withRename.body.projects.rows[0]?.links[0];
    if (activeRow?.state === "active") {
      expect(activeRow.workScope.label).toContain("Topic:");
      expect(activeRow.workScope.label).not.toContain("Task");
      expect(activeRow.workScope.choose.name).toContain("topic");
    }

    // In-context project, environment and palette helpers stay coherent with the page model.
    const readyAccount: Extract<SharedContextAccountOverview, { kind: "ready" }> = {
      kind: "ready",
      session: createManagedRelaySession({
        accountId: "account-a",
        readClerkToken: () => Promise.resolve(null),
      }),
      sessionKey: "s1",
      partition: { relayOrigin: "https://relay.example.test", sessionEpoch: 1 },
      overview: account({
        readAt: "2026-11-30T12:00:00.000Z",
        capabilities: {
          summary: true,
          suppressionPages: true,
          renameSharedProject: true,
          threadCaptureExclusion: true,
        },
        environments: [
          {
            environmentId: "env-a",
            state: "bound",
            lastSyncedRevision: 42,
            sync: { revision: 42, receivedAt: "2026-11-30T11:59:00.000Z" },
          },
        ],
        links: [{ ...link("checkout-a", "active"), captureEnabled: true }],
      }).overview,
      checkedAt: DateTime.makeUnsafe("2026-11-30T12:00:00.000Z"),
      refreshing: false,
      refreshError: null,
      pending: false,
    };
    const envA = place(macbook, "MacBook Pro");
    const projectInContext = Page.projectControls({
      account: readyAccount,
      environmentId: macbook,
      projectId: checkout,
      environments: [envA],
      localProjectName: "cocode",
    });
    expect(projectInContext.rename?.intent.label).toBe("Rename project");
    expect(projectInContext.unlink?.intent.label).toBe("Unlink");
    expect(projectInContext.capture?.checked).toBe(true);
    expect(projectInContext.topic?.label).toContain("Topic:");

    const envInContext = Page.environmentControls({
      account: readyAccount,
      environment: envA,
      check: null,
    });
    expect(envInContext.status.label).toBe("In sync");
    expect(envInContext.sync.kind).toBe("current");

    const commands = Page.paletteCommands(readyAccount);
    expect(commands.map((item) => item.id)).toContain("shared-context:open:overview");
    expect(commands.map((item) => item.id)).toContain("shared-context:add-memory");
    expect(commands.map((item) => item.id)).toContain("shared-context:run-day-dream");

    // Account-level History exposes excluded threads (including deleted threads) with a capability-gated re-enable action.
    const devicesWithExcluded = Page.buildView({
      view: "devices",
      data: account({
        capabilities: { threadCaptureExclusion: true },
        excludedThreads: [{ environmentId: "env-a", threadId: "deleted-thread-1", excludedAt: 8 }],
      }),
      context: context({ environments: [envA] }),
      filter: "all",
      lists: firstPages,
    });
    expect(devicesWithExcluded.body.view).toBe("devices");
    if (devicesWithExcluded.body.view === "devices") {
      expect(devicesWithExcluded.body.history.summary).toContain("1 thread with capture off");
      expect(devicesWithExcluded.body.history.excludedThreads).toHaveLength(1);
      expect(devicesWithExcluded.body.history.excludedThreads[0]?.enable?.intent).toMatchObject({
        kind: "control",
        command: {
          _tag: "set-thread-capture",
          environmentId: "env-a",
          threadId: "deleted-thread-1",
          enabled: true,
        },
      });
    }
    const devicesFlagOff = Page.buildView({
      view: "devices",
      data: account({
        capabilities: { threadCaptureExclusion: false },
        excludedThreads: [{ environmentId: "env-a", threadId: "deleted-thread-1", excludedAt: 8 }],
      }),
      context: context({ environments: [envA] }),
      filter: "all",
      lists: firstPages,
    });
    if (devicesFlagOff.body.view === "devices") {
      expect(devicesFlagOff.body.history.excludedThreads).toHaveLength(1);
      expect(devicesFlagOff.body.history.excludedThreads[0]?.enable).toBeNull();
    }
  });

  it("[control:scp-vocab-docs] keeps docs/user/shared-context.md, docs/user/README.md and glossary.md aligned with VOCABULARY and Topic", () => {
    const repoRoot = NodePath.resolve(
      NodeURL.fileURLToPath(new URL("../../../..", import.meta.url)),
    );
    const userDoc = NodeFS.readFileSync(
      NodePath.resolve(repoRoot, "docs/user/shared-context.md"),
      "utf8",
    );
    const userIndex = NodeFS.readFileSync(
      NodePath.resolve(repoRoot, "docs/user/README.md"),
      "utf8",
    );
    const glossary = NodeFS.readFileSync(
      NodePath.resolve(repoRoot, "docs/internals/glossary.md"),
      "utf8",
    );

    for (const entry of Object.values(Page.VOCABULARY)) {
      expect(userDoc).toContain(entry.term);
      expect(userDoc).toContain(entry.explainer);
    }
    for (const view of Object.values(Page.PAGE_VIEWS)) {
      expect(userDoc).toContain(view.title);
    }
    expect(userDoc).not.toMatch(/\bTask\b/);
    expect(userIndex).toContain("[Shared context](./shared-context.md)");
    expect(glossary).toContain("**Topic**:");
    expect(glossary).toContain("_Avoid_: Task, ticket.");
    expect(glossary).toContain("_Code_: `workScope`.");
  });

  it("[control:b02-batch-selection] scopes Select all to loaded rows capped at 50, blocks destructive batch approves, reconciles partial receipts, and maps mobile swipes", () => {
    const ids = Array.from({ length: 55 }, (_, index) => RecordId.make(`rev-${index + 1}`));
    const loadedReviews = ids.map((id) => reviewItem(id, `Candidate ${id}`));
    const memoryActive = decodeRecord({
      recordId: "mem-active",
      revision: 1,
      changedAt: 1,
      author: { _tag: "routine", runId: "run-1", claimEpoch: 1 },
      body: {
        _tag: "memory",
        scope: { _tag: "personal" },
        claim: "Active memory",
        basis: "owner-input",
        evidence: [],
      },
    });
    const memoryForgotten = decodeRecord({
      recordId: "mem-forgotten",
      revision: 1,
      changedAt: 1,
      author: { _tag: "routine", runId: "run-1", claimEpoch: 1 },
      body: {
        _tag: "memory",
        scope: { _tag: "personal" },
        claim: "Forgotten memory",
        basis: "owner-input",
        evidence: [],
      },
    });
    const activeSuppression = decodeSuppression({
      suppressionId: "sup-1",
      record: { recordId: "mem-forgotten", revision: 1 },
      units: [],
      claimFingerprint: "a".repeat(64),
      state: "active",
      changedAt: 2,
    });
    const directReq = decodeControlRequest({
      requestId: "req-direct",
      environmentId: "env-a",
      proposer: { _tag: "routine", runId: "run-1" },
      state: "pending",
      changedAt: 2,
      command: { _tag: "set-storage-limit", limitBytes: 10_000_000 },
    });
    const destructiveReq = decodeControlRequest({
      requestId: "req-destructive",
      environmentId: "env-a",
      proposer: { _tag: "routine", runId: "run-1" },
      state: "pending",
      changedAt: 2,
      command: {
        _tag: "forget-memory",
        record: { recordId: "mem-active", revision: 1 },
        previewDigest: "a".repeat(64),
      },
    });
    const replaceReq = decodeControlRequest({
      requestId: "req-replace",
      environmentId: "env-a",
      proposer: { _tag: "routine", runId: "run-1" },
      state: "pending",
      changedAt: 2,
      command: {
        _tag: "correct-memory",
        scope: { _tag: "personal" },
        statement: "Replacement claim",
        supersedes: { recordId: "mem-active", revision: 1 },
      },
    });

    const capableData = account(
      {
        capabilities: { batchControl: true },
        suppressions: [activeSuppression],
        pendingRequests: [directReq, destructiveReq, replaceReq],
        reviewItems: 55,
      },
      [...loadedReviews, memoryActive, memoryForgotten],
    );
    const legacyData = account(
      {
        capabilities: {},
        suppressions: [activeSuppression],
        pendingRequests: [directReq, destructiveReq],
      },
      [...loadedReviews.slice(0, 2), memoryActive],
    );

    expect(Batch.isBatchControlSupported(capableData.overview)).toBe(true);
    expect(Batch.isBatchControlSupported(legacyData.overview)).toBe(false);

    const selectableReviewIds = Batch.selectableRecordIds(capableData, "review");
    expect(selectableReviewIds).toHaveLength(55);
    const allSelected = Batch.selectAllLoaded(selectableReviewIds);
    expect(allSelected.size).toBe(BATCH_CONTROL_ITEM_LIMIT);
    expect(Batch.toggleSelection(allSelected, RecordId.make("rev-51")).size).toBe(
      BATCH_CONTROL_ITEM_LIMIT,
    );

    expect(Batch.selectableRecordIds(capableData, "memories")).toEqual([
      RecordId.make("mem-active"),
    ]);

    expect(Batch.recordBatchActions(legacyData, new Set([RecordId.make("rev-1")]))).toEqual([]);

    const forgetActions = Batch.recordBatchActions(
      capableData,
      new Set([RecordId.make("mem-active")]),
    );
    expect(forgetActions).toMatchObject([
      {
        key: "forget",
        destructive: true,
        intent: {
          kind: "forget-batch",
          records: [{ recordId: "mem-active", revision: 1 }],
        },
      },
    ]);

    const mixedRequests = Batch.requestBatchActions(
      capableData,
      new Set([ControlRequestId.make("req-direct"), ControlRequestId.make("req-destructive")]),
    );
    expect(mixedRequests.actions.map((action) => action.key)).toEqual(["reject"]);
    expect(mixedRequests.destructiveNote).toContain("Destructive requests must be reviewed");

    const replaceRequests = Batch.requestBatchActions(
      capableData,
      new Set([ControlRequestId.make("req-direct"), ControlRequestId.make("req-replace")]),
    );
    expect(replaceRequests.actions.map((action) => action.key)).toEqual(["reject"]);
    expect(replaceRequests.destructiveNote).toContain(
      "Some selected requests need individual review",
    );

    const directOnlyRequests = Batch.requestBatchActions(
      capableData,
      new Set([ControlRequestId.make("req-direct")]),
    );
    expect(directOnlyRequests.actions.map((action) => action.key)).toEqual(["approve", "reject"]);
    expect(directOnlyRequests.destructiveNote).toBeNull();

    const selectedTwo = new Set([RecordId.make("rev-1"), RecordId.make("rev-2")]);
    const batchActions = Batch.recordBatchActions(capableData, selectedTwo);
    const dismissAction = batchActions.find((action) => action.key === "dismiss");
    if (dismissAction?.intent.kind !== "control") throw new Error("Expected dismiss control");
    const partialReceipt = decodeReceipt({
      actor: "account-a",
      accountRevision: 3,
      outcome: {
        _tag: "batch",
        items: [
          { _tag: "applied", refs: [{ _tag: "record", recordId: "rev-1" }] },
          { _tag: "rejected", reason: "stale-revision" },
        ],
      },
    });
    expect([
      ...Batch.reconcileSelectionAfterReceipt(
        selectedTwo,
        dismissAction.itemKeys,
        dismissAction.intent.command,
        partialReceipt,
      ),
    ]).toEqual([RecordId.make("rev-2")]);

    const contested = decodeRecord({
      ...encodeRecord(reviewItem("rev-contested", "Contested candidate")),
      body: {
        _tag: "review-item",
        reason: "correction-dispute",
        scope: { _tag: "personal" },
        candidate: "Contested candidate",
        sources: [],
        contests: { recordId: "mem-active", revision: 1 },
      },
    });
    const page = Page.buildPage(
      account(
        {
          capabilities: { batchControl: true },
          pendingRequests: [directReq, destructiveReq],
          reviewItems: 1,
        },
        [contested, memoryActive],
      ),
      context(),
      "review",
      firstPages,
    );
    const reviewRow = page.records.rows[0];
    if (reviewRow === undefined) throw new Error("Expected review row");
    const swipe = Batch.recordSwipeActions(reviewRow);
    expect(swipe?.accept.intent).toMatchObject({
      kind: "control",
      command: { _tag: "resolve-review", resolution: "accept-candidate" },
    });
    expect(
      swipe?.accept.intent.kind === "control" ? swipe.accept.intent.confirmation : "bad",
    ).toBeUndefined();
    expect(swipe?.dismiss.intent).toMatchObject({
      kind: "control",
      command: { _tag: "resolve-review", resolution: "dismiss" },
    });
    expect(reviewRow.decisions.map((d) => d.intent.label)).toEqual([
      "Accept",
      "Keep current",
      "Dismiss",
    ]);

    const directRow = page.attention.requests.find((r) => r.key === "req-direct");
    const destructiveRow = page.attention.requests.find((r) => r.key === "req-destructive");
    if (directRow === undefined || destructiveRow === undefined) {
      throw new Error("Expected request rows");
    }
    const directSwipe = Batch.requestSwipeActions(directRow);
    expect(directSwipe.approve?.intent).toMatchObject({
      kind: "control",
      command: { _tag: "decide-control-request", requestId: "req-direct", decision: "accept" },
    });
    expect(
      directSwipe.approve?.intent.kind === "control"
        ? directSwipe.approve.intent.confirmation
        : "bad",
    ).toBeUndefined();
    const destructiveSwipe = Batch.requestSwipeActions(destructiveRow);
    expect(destructiveSwipe.approve).toBeNull();
    expect(destructiveSwipe.reject.intent).toMatchObject({
      kind: "control",
      command: {
        _tag: "decide-control-request",
        requestId: "req-destructive",
        decision: "reject",
      },
    });
  });
});

describe("project memory in a thread", () => {
  const thread = {
    environmentId: macbook,
    projectId: checkout,
    threadId: ThreadId.make("thread-a"),
  };
  const overview = account({ links: [link(checkout, "active", false)] }).overview;
  it("keeps only a masked sentence or the user's selection in the pending action", () => {
    const text = "Use password=fixture-value for tests. Leave the chat private.";
    expect(Page.rememberProjectMemory(thread, text).statement).toBe(
      "Use password=************* for tests.",
    );
    expect(Page.rememberProjectMemory(thread, text, "fixture-value").statement).toBe(
      "*************",
    );
    expect(Page.rememberProjectMemory(thread, text, "Leave the chat private.").statement).toBe(
      "Leave the chat private.",
    );
  });

  it("hides each key line of a selection inside a private key [control:sc-memory-selected-key]", () => {
    const label = "PRIVATE KEY";
    const lines = ["MIIFixtureOnly9+first", "MIIFixtureOnly9+second", "MIIFix9="];
    const key = [`-----BEGIN ${label}-----`, ...lines, `-----END ${label}-----`].join("\n");
    const text = `Use **this key** for [tests](https://example.test):\n\n${key}\n\nLeave the chat private.`;
    const statement = (selection: string) =>
      Page.rememberProjectMemory(thread, text, selection).statement;

    expect(statement(lines.join("\n"))).toMatch(/^\*+$/);
    expect(statement(lines.join(" "))).toBe(
      "********************* ********************** ********",
    );
    expect(statement(`${lines[1]}\r\n${lines[2]}`)).toBe("**********************\r\n********");
    expect(statement(`Only9+second ${lines[2]} Leave the chat private.`)).toBe(
      "************ ******** Leave the chat private.",
    );
    expect(statement(`for tests: ${lines[1]}`)).toBe("for tests: **********************");
    expect(statement("Use this key for tests:")).toBe("Use this key for tests:");
  });

  it.each([
    [
      "password: a",
      "Always run a **database migration** after a schema change.",
      "Always run a database migration after a schema change.",
    ],
    ["password: a", "Read [a guide](https://example.test/b) now.", "Read a guide now."],
    [
      "password=test",
      "Run the *tests* before you push the latest build.",
      "Run the tests before you push the latest build.",
    ],
    [
      "apiKey = process.env.OPENAI_API_KEY",
      "Read `process.env` **once** at the start.",
      "Read process.env once at the start.",
    ],
    [
      "password=hunter2!",
      "See [the guide](https://example.test) and run it.",
      "See the guide and run it.",
    ],
  ])(
    "keeps a rendered selection beside the credential %s [control:sc-memory-ordinary-selection]",
    (credential, sentence, selection) => {
      expect(
        Page.rememberProjectMemory(thread, `${credential}\n\n${sentence}`, selection).statement,
      ).toBe(selection);
    },
  );

  it.each([
    ["hunter2!?", "hunter2!? for", "********* for"],
    ["hunter2!?", "Use password=hunter2!? for", "Use password=********* for"],
    ["hunter2!?", "hunter2!? for the test server.", "********* for the test server."],
    ["abcd", "abcd for the test server.", "**** for the test server."],
    ["correcthorse", "horse for the test server.", "***** for the test server."],
    [
      "abcd",
      "abcd for the test server. Never share it, not even once",
      "**** for the test server. Never share it, not even once",
    ],
    ["correcthorse", "horse for a server that I renamed", "***** for a server that I renamed"],
    [
      "correcthorse",
      "It is correcthorse on a renamed server",
      "It is ************ on a renamed server",
    ],
    ["correct9horse", "It is correct9h on a renamed server", "It is ********* on a renamed server"],
  ])(
    "hides the credential %s in the rendered selection %s [control:sc-memory-rendered-credential]",
    (credential, selection, expected) => {
      const text = `1. Use \`password=${credential}\` for [the test](https://example.test/a) server.\n2. Never share it, not even&nbsp;once.`;
      expect(Page.rememberProjectMemory(thread, text, selection).statement).toBe(expected);
    },
  );

  it.each([
    [
      "main",
      "Merge into <code>main</code>. Remain on maintenance.",
      "Merge into main. Remain on maintenance.",
    ],
    ["data", "Back up the [database][db] and metadata.", "Back up the database and metadata."],
  ])(
    "keeps longer words that hold the credential %s [control:sc-memory-longer-words]",
    (credential, sentence, expected) => {
      const selection = sentence.replace(/<[^>]*>|\]\[db\]|\[/g, "");
      expect(
        Page.rememberProjectMemory(thread, `password=${credential}\n\n${sentence}`, selection)
          .statement,
      ).toBe(expected);
    },
  );

  it.each([
    ["password=latest9", "test"],
    ["password=lat12est", "12"],
    ["apiKey=goOKgo99", "OK"],
  ])(
    "keeps a whole line of a selection that only occurs inside %s [control:sc-memory-short-line]",
    (credential, line) => {
      const text = `${credential}\n\nSee <kbd>the guide</kbd>:\n\n- ${line}\n- build`;
      const selection = `See the guide:\n${line}\nbuild`;
      expect(Page.rememberProjectMemory(thread, text, selection).statement).toBe(selection);
    },
  );

  it.each([
    ["password=zebra ![alt words](https://example.test/a) then", "zebra then", "***** then"],
    [
      "password=zebra\\_lion8 for [it](https://example.test/a) now",
      "zebra_lion8 for it now",
      "*********** for it now",
    ],
    ["password=correcthorsebattery for <b>it</b>", "horsebattery for it", "************ for it"],
    ['password="zebra stripes four" for <b>it</b>', "stripes four for it", "******* **** for it"],
    [
      "Set PASSWORD=zebra\\_lion8 and press <kbd>Enter</kbd> now.",
      "zebra_lion8 and press Enter now.",
      "*********** and press Enter now.",
    ],
    [
      "Use password: x9k, then press <kbd>Enter</kbd> now.",
      "x9k, then press Enter now.",
      "***, then press Enter now.",
    ],
    [
      'password="correct9horse" and press <kbd>Enter</kbd> now.',
      '9horse" and press Enter now.',
      '******" and press Enter now.',
    ],
    ["password=ab9&amp;cd in [the guide][ref]", "ab9&cd in the guide", "****cd in the guide"],
    [
      "Use **password**: hunter2 in <b>it</b>",
      "password: hunter2 in it",
      "password: ******* in it",
    ],
    [
      "Set password=hunter2,next and press <kbd>Enter</kbd> at <https://example.test/a>.",
      "word=hunter2,next and press Enter at https://example.test/a.",
      "word=*******,next and press Enter at https://example.test/a.",
    ],
    [
      'Set {"password":"hunter2"} and press <kbd>Enter</kbd> at <https://example.test/a>.',
      'word":"hunter2"} and press Enter at https://example.test/a.',
      'word":"*******"} and press Enter at https://example.test/a.',
    ],
    [
      "Set password=zebra\\_lion8,next and press <kbd>Enter</kbd> at [a guide][ref] 1&amp;2.",
      "word=zebra_lion8,next and press the Enter key",
      "word=***********,next and press the Enter key",
    ],
  ])(
    "hides the credential of %s in a selection that starts inside it [control:sc-memory-cut-selection]",
    (text, selection, expected) => {
      expect(Page.rememberProjectMemory(thread, text, selection).statement).toBe(expected);
    },
  );

  it("copies a prior project claim into an independent correction without changing its source", () => {
    const original = decodeRecord({
      recordId: "prior",
      revision: 1,
      changedAt: 1,
      author: { _tag: "routine", runId: "prior-run", claimEpoch: 1 },
      body: {
        _tag: "memory",
        scope: { _tag: "project", sharedProjectId: "project-a" },
        claim: "Use the relay.",
        basis: "repository-observation",
        evidence: [],
      },
    });
    const row = Page.buildPage(account({}, [original]), context(), "memories", firstPages).records
      .rows[0];
    const promote = row?.more.find(
      (action) => action.intent.label === "Remember for this project",
    )?.intent;
    if (promote?.kind !== "form") throw new Error("Missing project memory form");
    expect(promote.form.fields[0]?.value).toBe("Use the relay.");
    expect(buildControl(promote.form, { statement: "Use vp." })).toMatchObject({
      _tag: "Success",
      success: {
        _tag: "correct-memory",
        scope: { _tag: "project", sharedProjectId: "project-a" },
        statement: "Use vp.",
        supersedes: null,
      },
    });
  });

  it("shows an unavailable revision without replacing the text of another revision", () => {
    const sent = checked(undefined, {
      link: { kind: "linked", sharedProjectId: "project-a", captureEnabled: false },
      projectMemoryDelivery: {
        kind: "sent",
        threadId: thread.threadId,
        runId: "run",
        memories: [
          { ref: { recordId: "r", revision: 1 }, statement: null },
          { ref: { recordId: "s", revision: 2 }, statement: "Use vp." },
        ],
      },
    });
    expect(Page.projectMemoryDelivery(overview, thread, sent)).toEqual({
      label: "2 memories sent",
      statements: [
        { key: "r:1", text: "This revision is no longer available." },
        { key: "s:2", text: "Use vp." },
      ],
    });
  });

  it("hides a receipt from a different thread, project or account and treats a missing receipt as unknown", () => {
    const linked = {
      kind: "linked",
      sharedProjectId: "project-a",
      captureEnabled: false,
    } satisfies typeof SharedContextStatusResult.Encoded.link;
    const sent = checked(undefined, {
      link: linked,
      projectMemoryDelivery: {
        kind: "sent",
        runId: "turn-1",
        threadId: thread.threadId,
        memories: [{ ref: { recordId: "r", revision: 1 }, statement: "Use vp." }],
      },
    });
    expect(Page.projectMemoryDelivery(overview, thread, sent)).toEqual({
      label: "1 memory sent",
      statements: [{ key: "r:1", text: "Use vp." }],
    });
    const behind = checked(undefined, {
      ...sent,
      availability: {
        kind: "active",
        accountId: "account-a",
        mode: "current",
        lastSyncedRevision: 41,
      },
    });
    expect(Page.projectMemoryDelivery(overview, thread, behind)).toEqual({
      label: "Sync pending",
      statements: [],
    });
    expect(
      Page.projectMemoryDelivery(overview, thread, checked(undefined, { link: linked })),
    ).toEqual({ label: "Delivery unknown", statements: [] });
    expect(
      Page.projectMemoryDelivery(overview, { ...thread, latestRunId: RunId.make("turn-2") }, sent),
    ).toEqual({ label: "Delivery unknown", statements: [] });
    for (const status of [
      { ...sent, projectId: ProjectId.make("checkout-b") },
      { ...sent, link: { ...linked, sharedProjectId: SharedProjectId.make("project-b") } },
    ]) {
      expect(Page.projectMemoryDelivery(overview, thread, status).statements).toEqual([]);
    }
    expect(
      Page.projectMemoryDelivery(overview, { ...thread, threadId: ThreadId.make("thread-b") }, sent)
        .statements,
    ).toEqual([]);
    expect(
      Page.projectMemoryDelivery({ ...overview, accountId: AccountId.make("other") }, thread, sent)
        .statements,
    ).toEqual([]);
  });
});
