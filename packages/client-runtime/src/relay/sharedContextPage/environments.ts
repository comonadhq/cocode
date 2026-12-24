import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type {
  AccountId,
  AccountOverview,
  AccountQuery,
  DayDreamPass,
  DayDreamReadiness,
  DayDreamRun,
  EnvironmentBindingView,
  ImportGrant,
  ImportGrantId,
  ProviderRootGrant,
  ProviderRootKind,
  PublicationHold,
  PublicationRejection,
  UserControlCommand,
} from "@cocode/contracts/sharedContext";
import type { SharedContextStatusResult } from "@cocode/contracts/sharedContextRpc";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { mSource, msg } from "gt-i18n";
import {
  choice,
  control,
  dayDreamWaitsFor,
  field,
  liveBatch,
  outcomeText,
  passProgress,
  passStatus,
  PASS_STOPPED,
  runCounts,
  runStatus,
  type PanelAction,
  type PanelChoice,
  type PanelContext,
} from "../sharedContextPanel.ts";
import { scheduleTimeZoneLabel } from "../../scheduledTaskTimeZone.ts";
import { HELD_DATA_MEANING } from "../sharedContextFlow.ts";
import type { ListState, SharedContextAccountData } from "../sharedContextState.ts";
import type {
  ClearHeld,
  DayDream,
  EnvironmentCheck,
  EnvironmentRow,
  EnvironmentSync,
  Environments,
  FolderRow,
  Imports,
  LocalCheck,
  PageContext,
  RunRow,
  Status,
  Tone,
} from "./model.ts";
import {
  LABELS,
  NO_ACCOUNT_ENVIRONMENT,
  SECTION_TITLES,
  accessBlocker,
  accountEnvironmentIds,
  formAction,
  importBlocker,
  listView,
  named,
  paging,
  plural,
  reach,
  type Names,
  type Reach,
} from "./shared.ts";
import { unlinkAction } from "./projects.ts";

const DAY_DREAM_MEANING =
  "At its scheduled time, day dream turns captured work into memories, progress, work snapshots and plan proposals. Memories with clear support from your messages or repository files publish directly, and so do progress and work snapshots. Uncertain, imported and disputed memories and plan changes wait under To review.";
function folderForm(kind: ProviderRootKind, environments: ReadonlyArray<PanelChoice>): PanelAction {
  const source = { claude: "Claude", codex: "Codex", configured: "Markdown" }[kind];
  const contents =
    kind === "configured"
      ? choice(
          "markdownKind",
          "Markdown content",
          [
            { value: "memory", label: msg("Memory suggestions") },
            { value: "plan", label: msg("Plan suggestions") },
          ],
          "memory",
        )
      : choice(
          "layout",
          "Folder contents",
          [
            { value: "home", label: mSource(msg`Whole ${{ source }} home`) },
            { value: "memory", label: msg("Memories only") },
            { value: "plans", label: msg("Plans only") },
          ],
          "home",
        );
  return formAction(`${source} folder`, {
    title: mSource(msg`Approve a ${{ source }} folder`),
    description: msg(
      "CoCode scans only the folder you approve. You review every file before it is imported.",
    ),
    submitLabel: msg("Approve folder"),
    fields: [
      choice("environment", "Environment", environments),
      field("path", "Folder path"),
      field("label", "Name"),
      contents,
    ],
    command: (values) => ({
      _tag: "set-provider-root",
      environmentId: values.environment,
      kind,
      canonicalPath: values.path,
      originLabel: values.label,
      ...(kind === "configured"
        ? { layout: "markdown", markdownKind: values.markdownKind }
        : { layout: values.layout }),
      enabled: true,
    }),
  });
}

export function buildImports(
  data: SharedContextAccountData,
  context: PageContext,
  after: ImportGrantId | null,
  state: ListState,
  names: Names,
): Imports {
  const overview = data.overview;
  const environments = [...accountEnvironmentIds(overview.environments)].map((id) => ({
    value: id,
    label: names.environment(id),
  }));
  const roots = overview.controls.providerRoots;
  const sourceLabel = (root: ProviderRootGrant) => {
    if (root.kind === "configured")
      return root.markdownKind === "plan"
        ? msg("Markdown plan suggestions")
        : msg("Markdown memory suggestions");
    const provider = root.kind === "claude" ? "Claude" : "Codex";
    return root.layout === "memory"
      ? `${provider} memories`
      : root.layout === "plans"
        ? `${provider} plans`
        : `${provider} home`;
  };
  const folderRow = (root: ProviderRootGrant): FolderRow => {
    const title = `${root.originLabel} on ${names.environment(root.environmentId)}`;
    const command = (enabled: boolean): UserControlCommand => ({
      _tag: "set-provider-root",
      environmentId: root.environmentId,
      kind: root.kind,
      canonicalPath: root.canonicalPath,
      originLabel: root.originLabel,
      layout: root.layout,
      markdownKind: root.markdownKind,
      enabled,
    });
    const common = {
      key: root.rootId,
      label: root.originLabel,
      environment: names.environment(root.environmentId),
      path: root.canonicalPath,
      source: sourceLabel(root),
      state: root.state,
      moreName: `More actions: ${title}`,
    };
    return root.state === "active"
      ? {
          ...common,
          status: { label: msg("Approved"), tone: "success" },
          review: {
            ...named(`Review files: ${title}`, {
              kind: "scan",
              label: msg("Review files"),
              root,
            }),
            blocked: importBlocker(context.environments, overview.links, root.environmentId),
          },
          revoke: named(
            `Revoke: ${title}`,
            control(
              "Revoke folder",
              command(false),
              "Revoke this folder? Pending imports will need a new approval.",
            ),
          ),
          approveAgain: null,
        }
      : {
          ...common,
          status: { label: msg("Revoked"), tone: "neutral" },
          review: null,
          revoke: null,
          approveAgain: named(`Approve again: ${title}`, control("Approve again", command(true))),
        };
  };
  const grantStatus = {
    authorized: { label: msg("Approved"), tone: "info" },
    uploaded: { label: msg("Imported"), tone: "success" },
    revoked: { label: msg("Revoked"), tone: "neutral" },
  } satisfies Record<ImportGrant["state"], Status>;
  const list = listView(state, "import approvals");
  return {
    title: SECTION_TITLES.imports,
    meaning:
      "CoCode scans only the folder you approve. You review every file before it is imported. Imported memories and plans stay suggestions until you review them.",
    addFolder:
      environments.length === 0
        ? []
        : (["claude", "codex", "configured"] as const).map((kind) =>
            folderForm(kind, environments),
          ),
    addFolderHint: environments.length === 0 ? NO_ACCOUNT_ENVIRONMENT : null,
    folders: roots.map(folderRow),
    list,
    grants: data.importGrants.map((grant) => ({
      key: grant.importGrantId,
      project: names.project(grant.sharedProjectId),
      detail: `${plural(grant.selections.length, "selected file", "selected files")} from ${names.environment(grant.environmentId)}`,
      state: grant.state,
      status: grantStatus[grant.state],
      retry:
        grant.state === "authorized"
          ? {
              ...named(
                `Queue upload again: ${names.project(grant.sharedProjectId)} from ${names.environment(grant.environmentId)}`,
                {
                  kind: "retry-import",
                  label: msg("Queue upload"),
                  environmentId: grant.environmentId,
                  previewId: grant.previewId,
                  importGrantId: grant.importGrantId,
                },
              ),
              blocked: accessBlocker(context.environments, grant.environmentId),
            }
          : null,
    })),
    paging: list.kind === "loaded" ? paging("imports", after, data.nextImportGrants) : null,
    detectionLimit:
      "CoCode masks credentials it detects before upload. Detection can miss secrets, so check the reviewed text before you approve an import.",
    empty: roots.length === 0 ? "No approved folders." : null,
  };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function runTitle(
  run: Pick<DayDreamRun, "dueKey" | "requestedAt">,
  formatTime: PageContext["formatTime"],
): string {
  const requested = Option.match(
    run.requestedAt === undefined ? Option.none() : DateTime.make(run.requestedAt),
    { onNone: () => "", onSome: (at) => ` · ${formatTime(at)}` },
  );
  if (run.dueKey.startsWith("manual:")) return mSource(msg`Run now${{ requested }}`);
  if (run.dueKey.startsWith("followup:")) return mSource(msg`Follow-up run${{ requested }}`);
  const night = /:(\d{4})-(\d{2})-(\d{2})$/.exec(run.dueKey);
  const month = MONTHS[Number(night?.[2]) - 1];
  return night === null || month === undefined
    ? mSource(msg`Day dream run${{ requested }}`)
    : mSource(msg`Scheduled run · ${{ day: Number(night[3]) }} ${{ month }} ${{ year: night[1] }}`);
}

const joinedRequests = (count: number) =>
  count === 0 ? [] : [plural(count, "Run now request joined", "Run now requests joined")];

const when = (context: PageContext, at: DateTime.Utc) =>
  context.formatWhen?.(at) ?? `at ${context.formatTime(at)}`;

function passNote(
  pass: DayDreamPass,
  overview: Pick<AccountOverview, "readAt" | "links">,
  context: PageContext,
): ReadonlyArray<string> {
  const state = pass.state;
  if (state._tag === "stopped") return [PASS_STOPPED[state.reason]];
  if (state._tag !== "running" || liveBatch(pass, overview.readAt) !== null) return [];
  const readAt = overview.readAt === undefined ? null : Date.parse(overview.readAt);
  const next = Option.filter(
    pass.nextBatchAt === undefined ? Option.none() : DateTime.make(pass.nextBatchAt),
    (at) => readAt === null || DateTime.toEpochMillis(at) > readAt,
  );
  return [
    Option.match(next, {
      onNone: () => `Waiting for ${dayDreamWaitsFor(overview.links)}`,
      onSome: (at) => `Next batch ${when(context, at)}`,
    }),
  ];
}

function dayDreamRows(
  overview: AccountOverview,
  context: PageContext,
  names: Names,
): ReadonlyArray<RunRow> {
  const passes = overview.passes;
  const runs =
    passes === undefined ? overview.runs : overview.runs.filter((run) => run.passId === undefined);
  const outcomes = (title: string, query: AccountQuery) =>
    named(`Input outcomes: ${title}`, { kind: "query", label: msg("Input outcomes"), query });
  return [
    ...(passes ?? []).map((pass): RunRow => {
      const title = runTitle(pass, context.formatTime);
      return {
        key: pass.passId,
        title,
        status: passStatus(pass, overview.readAt, names.environment),
        detail: [
          passProgress(pass),
          ...joinedRequests(pass.joinedRequests),
          ...passNote(pass, overview, context),
        ].join(" · "),
        outcomes: outcomes(title, { _tag: "pass", passId: pass.passId }),
      };
    }),
    ...runs.map((run): RunRow => {
      const title = runTitle(run, context.formatTime);
      return {
        key: run.runId,
        title,
        status: runStatus(run, overview, names.environment),
        detail: [
          outcomeText(runCounts(run), run.inputCount),
          ...joinedRequests(run.joinedRequests),
        ].join(" · "),
        outcomes: outcomes(title, { _tag: "run", runId: run.runId }),
      };
    }),
  ];
}

function unavailableModel(
  name: string,
  dayDream: Extract<DayDreamReadiness, { readonly _tag: "unavailable" }>,
): string {
  const provider = dayDream.provider;
  switch (dayDream.reason) {
    case "not-ready":
      return provider === null
        ? `${name}: no text generation provider is ready`
        : `${name}: ${provider} is not ready for text generation`;
    case "off":
      return provider === null
        ? `${name}: the selected text generator is not available`
        : `${name}: the text generator ${provider} is off`;
    case "settings-unreadable":
      return `${name}: its settings could not be read`;
    default: {
      const unhandled: never = dayDream.reason;
      return unhandled;
    }
  }
}

function sharingBlocker(
  name: string,
  status: SharedContextStatusResult,
  accountId: AccountId,
): string | null {
  const availability = status.availability;
  switch (availability.kind) {
    case "signed-out":
      return status.relayUnreachable === true
        ? mSource(msg`${{ name }} cannot reach CoCode Connect`)
        : `${name} is not linked to an account`;
    case "relink-required":
      return `${name} needs a relink`;
    case "held":
      return availability.accountId !== accountId
        ? `${name} holds another account's data`
        : availability.reason === "recovery-hold"
          ? mSource(
              msg`${{ name }}: sharing is paused while CoCode Connect checks your account data`,
            )
          : `${name} holds local shared data`;
    case "active":
      return availability.accountId !== accountId
        ? `${name} shares with a different account`
        : status.relayUnreachable === true || availability.mode === "relay-unreachable"
          ? mSource(msg`${{ name }} cannot reach CoCode Connect`)
          : null;
    default: {
      const unhandled: never = availability;
      return unhandled;
    }
  }
}

function modelRow(
  name: string,
  status: SharedContextStatusResult,
  accountId: AccountId,
  binding: EnvironmentBindingView["state"] | undefined,
  linked: boolean,
): { readonly text: string; readonly ready: boolean } {
  const blocked = (text: string) => ({ text, ready: false });
  const dayDream = status.dayDream;
  if (dayDream === undefined) return blocked(`Update CoCode on ${name} to run day dream`);
  if (binding === "relink-required") return blocked(`${name} needs a relink`);
  if (binding === "revoked") return blocked(`${name} no longer shares with your account`);
  const sharing = sharingBlocker(name, status, accountId);
  if (sharing !== null) return blocked(sharing);
  if (!linked) return blocked(`No linked project on ${name}`);
  switch (dayDream._tag) {
    case "ready":
      return {
        text: `${name}: ${dayDream.provider} · ${dayDream.model}${dayDream.replaces === null ? "" : ` (${dayDream.replaces} is not available to this ${dayDream.provider} login)`}`,
        ready: true,
      };
    case "unavailable":
      return blocked(unavailableModel(name, dayDream));
    default: {
      const unhandled: never = dayDream;
      return unhandled;
    }
  }
}

export function buildDayDream(
  data: SharedContextAccountData,
  context: PageContext,
  environments: Environments,
  names: Names,
): DayDream {
  const overview = data.overview;
  const routine = overview.controls.routine;
  const linked = (id: EnvironmentId) =>
    overview.links.some((link) => link.environmentId === id && link.state === "active");
  const rows = [...context.checks]
    .filter(([id]) => reach(context.environments, id) !== "not-connected")
    .map(([id, status]) => ({
      key: id,
      ...modelRow(
        names.environment(id),
        status,
        overview.accountId,
        overview.environments.find((binding) => binding.environmentId === id)?.state,
        linked(id),
      ),
    }));
  const failures = [...context.failed].map(([key, text]) => ({ key, text }));
  const blocker = !overview.links.some((link) => link.state === "active")
    ? "No environment has a linked project, so day dream has nothing to run on."
    : rows.length > 0 && !rows.some((row) => row.ready)
      ? "No checked environment can run day dream. Check models lists why."
      : null;
  const status: DayDream["status"] = routine.enabled
    ? {
        label: msg("On"),
        tone: blocker !== null ? "warning" : rows.some((row) => row.ready) ? "success" : "neutral",
        enabled: true,
        blocker,
      }
    : { label: msg("Off"), tone: "neutral", enabled: false, blocker: null };
  const targets = environments.rows.flatMap((row) =>
    row.binding === "bound" && row.check.kind === "ready" ? [row.check.target] : [],
  );
  const running =
    routine.enabled && (overview.passes ?? []).some((pass) => pass.state._tag === "running")
      ? "Day dream is running"
      : null;
  const olderRuns = overview.olderRunCountWithoutPass ?? overview.olderRunCount;
  const schedule = (enabled: boolean): UserControlCommand => ({
    _tag: "set-routine",
    enabled,
    schedule: routine.schedule,
    profile: null,
  });
  return {
    title: SECTION_TITLES.dayDream,
    meaning: DAY_DREAM_MEANING,
    status,
    schedule: `Daily at ${routine.schedule.localTime} ${scheduleTimeZoneLabel(routine.schedule.timeZone, overview.dueNow?.dueAt) ?? routine.schedule.timeZone}`,
    due: Option.match(
      overview.dueNow === undefined ? Option.none() : DateTime.make(overview.dueNow.dueAt),
      {
        onNone: () => null,
        onSome: (at) =>
          `Due ${when(context, at)} · waiting for ${dayDreamWaitsFor(overview.links)}`,
      },
    ),
    models:
      rows.length === 0 && failures.length === 0
        ? {
            kind: "unchecked",
            hint: msg(
              "Each environment runs day dream with its default text generation model. Press Check models to see them.",
            ),
          }
        : { kind: "checked", rows: [...rows.map(({ key, text }) => ({ key, text })), ...failures] },
    checkModels: {
      label: msg("Check models"),
      targets,
      skipped: environments.rows.flatMap((row) =>
        row.binding === "relink-required"
          ? rows.some((model) => model.key === row.key)
            ? []
            : [{ environmentId: row.key, reason: `${row.name} needs a relink.` }]
          : row.binding === "bound" && row.check.kind === "blocked"
            ? [{ environmentId: row.key, reason: row.check.reason }]
            : [],
      ),
      blocked:
        targets.length > 0
          ? null
          : environments.rows.length === 0
            ? "Link an environment to your account first."
            : "No connected environment can be checked.",
    },
    edit: formAction("Edit schedule", {
      title: msg("Day dream schedule"),
      description: msg(
        "Day dream runs at this local time each day. A run waits until an online environment with a ready model and a linked project picks it up.",
      ),
      submitLabel: msg("Save schedule"),
      fields: [
        field("time", "Local time", routine.schedule.localTime, "time"),
        field("zone", "Time zone", routine.schedule.timeZone),
      ],
      command: (values) => ({
        _tag: "set-routine",
        enabled: routine.enabled,
        schedule: { localTime: values.time, timeZone: values.zone },
        profile: null,
      }),
    }),
    enable: routine.enabled
      ? null
      : control(
          "Turn on day dream",
          schedule(true),
          "At its scheduled time, an online environment runs day dream with that environment's default text generation model. Project overrides do not apply. Memories with clear support from your messages or repository files publish without review, and so do progress and work snapshots.",
        ),
    disable: routine.enabled ? control("Turn off day dream", schedule(false)) : null,
    runNow:
      routine.enabled && running === null
        ? control(
            "Run now",
            { _tag: "request-run-now", purpose: "day-dream" },
            "Run day dream now? If a run is already open, this request joins it.",
          )
        : null,
    running,
    runs: dayDreamRows(overview, context, names),
    olderRuns:
      olderRuns === undefined || olderRuns === 0
        ? null
        : `${plural(olderRuns, "older run is", "older runs are")} not shown.`,
  };
}

function heldUploads(reason: PublicationHold, count: number): string {
  const uploads = plural(count, "upload", "uploads");
  switch (reason) {
    case "capacity":
      return mSource(
        msg`${{ uploads }} held until the archive has space. Raise the archive limit or delete history.`,
      );
    case "incomplete-upload":
      return mSource(msg`${{ uploads }} interrupted. CoCode tries again.`);
    case "recovery-hold":
      return mSource(msg`${{ uploads }} paused while CoCode Connect checks your account data.`);
    default: {
      const unhandled: never = reason;
      return unhandled;
    }
  }
}

const RELINK_STEPS =
  'Link it again in CoCode Connect: Settings → Sharing & access on its desktop app, or run "cocode connect link" on a command-line host.';

const NOT_SHARED = {
  "link-inactive": "the project link ended",
  "link-generation-stale": "the project was linked again",
  "capture-disabled-after-capture": "capture was turned off",
  "deleted-source": "the source was deleted",
  "suppressed-evidence": "the source was forgotten",
  "stale-claim": "a newer day dream run took over",
  "routine-disabled": "day dream was turned off",
  "expected-revision-conflict": "the record changed first",
  "grant-mismatch": "the import approval no longer matches",
  "runtime-origin": "agent guidance is not shared",
  "out-of-scope": "they fall outside the shared project",
  "integrity-mismatch": "the uploaded data did not match",
} satisfies Record<PublicationRejection, string>;

type ActiveAvailability = Extract<
  SharedContextStatusResult["availability"],
  { readonly kind: "active" }
>;

function activeSync(
  status: SharedContextStatusResult,
  availability: ActiveAvailability,
  revision: number,
): "current" | "behind" | "unreachable" {
  if (status.relayUnreachable === true || availability.mode === "relay-unreachable")
    return "unreachable";
  const applied = availability.lastSyncedRevision;
  return availability.mode === "current" && applied !== null && applied >= revision
    ? "current"
    : "behind";
}

function localCheck(
  status: SharedContextStatusResult | undefined,
  failed: string | undefined,
  overview: AccountOverview,
  name: string,
  blocked: string | null,
  time: string | null,
): LocalCheck {
  if (status === undefined)
    return failed === undefined ? { kind: "unchecked" } : { kind: "failed", text: failed };
  const accountId = overview.accountId;
  const uploads = status.uploads;
  const notes = [
    ...uploads.held.map((item) => ({
      key: item.reason,
      text: heldUploads(item.reason, item.count),
    })),
    ...(uploads.rejectedReasons ?? []).map((item) => ({
      key: item.reason,
      text: mSource(
        msg`${{ uploads: plural(item.count, "upload", "uploads") }} not shared: ${{ reason: NOT_SHARED[item.reason] }}.`,
      ),
    })),
  ];
  const checked = (
    label: string,
    tone: Tone,
    detail: string,
    clearHeld: ClearHeld | null = null,
  ): LocalCheck => ({ kind: "checked", status: { label, tone }, detail, time, notes, clearHeld });
  const availability = status.availability;
  switch (availability.kind) {
    case "signed-out":
      return status.relayUnreachable === true
        ? checked(
            "Not synced yet",
            "warning",
            "This environment could not reach CoCode Connect, so it has not synced with your account yet.",
          )
        : checked(
            "Not linked to an account",
            "warning",
            "This environment is not linked to an account.",
          );
    case "relink-required":
      return checked(
        "Needs relink",
        "warning",
        `This environment must be linked again before it shares new work. ${RELINK_STEPS} Then press Check, and clear held data if it shows.`,
      );
    case "held":
      if (availability.accountId !== accountId)
        return checked(
          "Holds another account's data",
          "warning",
          "This environment holds local shared data for another account. Open that account's shared context to clear it.",
        );
      return availability.reason === "recovery-hold"
        ? checked("Sharing paused", "warning", HELD_DATA_MEANING[availability.reason])
        : checked(
            "Local data held",
            "warning",
            `${HELD_DATA_MEANING[availability.reason]} Clearing discards uploads that were not sent. Cloud history stays.`,
            { label: msg("Clear held data"), name: `Clear held data on ${name}`, blocked },
          );
    case "active": {
      if (availability.accountId !== accountId)
        return checked(
          "Linked to another account",
          "warning",
          "This environment shares with a different account.",
        );
      const notCurrent = {
        "snapshot-needed": { label: msg("Preparing account history"), tone: "info" },
        reconciling: { label: msg("Checking account settings"), tone: "info" },
        current: { label: msg("Behind your account"), tone: "info" },
        "relay-unreachable": { label: msg("Cannot reach your CoCode account"), tone: "warning" },
      } satisfies Record<typeof availability.mode, Status>;
      const sync = activeSync(status, availability, overview.revision);
      const shown: Status =
        sync === "current"
          ? { label: msg("In sync"), tone: "success" }
          : notCurrent[sync === "unreachable" ? "relay-unreachable" : availability.mode];
      const unreachable = status.relayUnreachable === true;
      const held = uploads.held.reduce((sum, item) => sum + item.count, 0);
      return checked(
        shown.label,
        shown.tone,
        [
          `${plural(uploads.pending, "upload", "uploads")} waiting, ${held} held, ${uploads.rejected} not shared.`,
          ...(unreachable && uploads.pending + held > 0
            ? ["Changes wait on this environment until it reaches your account."]
            : []),
          ...(overview.controls.capturePaused && uploads.pending > 0
            ? ["Capture is paused, so captured uploads wait until it resumes."]
            : []),
        ].join(" "),
      );
    }
    default: {
      const unhandled: never = availability;
      return unhandled;
    }
  }
}

const olderThanConnection = (local: LocalCheck, away: boolean): LocalCheck =>
  away && local.kind === "checked"
    ? {
        ...local,
        detail: mSource(
          msg`${{ detail: local.detail }} This result is from before this device lost its connection.`,
        ),
      }
    : local;

const UNKNOWN_SYNC: EnvironmentSync = { kind: "unknown" };

function storedSync(binding: EnvironmentBindingView, overview: AccountOverview) {
  const stored = binding.sync;
  if (binding.state !== "bound" || stored === undefined || overview.readAt === undefined)
    return null;
  const receivedAt = DateTime.make(stored.receivedAt);
  const asOf = DateTime.make(overview.readAt);
  if (Option.isNone(receivedAt) || Option.isNone(asOf)) return null;
  return {
    kind: stored.revision >= overview.revision ? "current" : "behind",
    source: "relay",
    receivedAt: receivedAt.value,
    asOf: asOf.value,
  } as const;
}

function checkedSync(
  status: SharedContextStatusResult,
  checkedAt: DateTime.Utc,
  overview: AccountOverview,
): EnvironmentSync {
  const availability = status.availability;
  switch (availability.kind) {
    case "signed-out":
      return status.relayUnreachable === true ? { kind: "unreachable", checkedAt } : UNKNOWN_SYNC;
    case "relink-required":
      return { kind: "held", reason: "relink-required", checkedAt };
    case "held":
      return { kind: "held", reason: availability.reason, checkedAt };
    case "active": {
      if (availability.accountId !== overview.accountId) return UNKNOWN_SYNC;
      const sync = activeSync(status, availability, overview.revision);
      return sync === "unreachable"
        ? { kind: "unreachable", checkedAt }
        : { kind: sync, source: "check", checkedAt };
    }
    default: {
      const unhandled: never = availability;
      return unhandled;
    }
  }
}

export function deriveEnvironmentSync(
  binding: EnvironmentBindingView,
  overview: AccountOverview,
  status: SharedContextStatusResult | undefined,
  times: PageContext["checkTimes"],
): EnvironmentSync {
  if (binding.state === "revoked") return UNKNOWN_SYNC;
  const stored = storedSync(binding, overview);
  const checkedAt = times.checkedAt.get(binding.environmentId);
  if (status === undefined || checkedAt === undefined) return stored ?? UNKNOWN_SYNC;
  if (stored !== null) {
    const receivedOnClient = DateTime.addDuration(
      stored.receivedAt,
      DateTime.distance(stored.asOf, times.overviewLoadedAt),
    );
    if (!DateTime.isGreaterThan(checkedAt, receivedOnClient)) return stored;
  }
  return checkedSync(status, checkedAt, overview);
}

function receivedAgo(receivedAt: DateTime.Utc, asOf: DateTime.Utc): string {
  const minutes = Math.floor(
    (DateTime.toEpochMillis(asOf) - DateTime.toEpochMillis(receivedAt)) / 60_000,
  );
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? `${plural(hours, "hour", "hours")} ago`
    : `${plural(Math.floor(hours / 24), "day", "days")} ago`;
}

function syncText(sync: EnvironmentSync, formatTime: PageContext["formatTime"]): string | null {
  const checked = (at: DateTime.Utc) => `${LABELS.checked(formatTime(at))}.`;
  const seen = (state: Extract<EnvironmentSync, { readonly kind: "current" | "behind" }>) =>
    state.source === "relay"
      ? `Received ${receivedAgo(state.receivedAt, state.asOf)}, as of ${formatTime(state.asOf)}.`
      : checked(state.checkedAt);
  switch (sync.kind) {
    case "unknown":
      return null;
    case "current":
      return mSource(msg`In sync with your account. ${{ seen: seen(sync) }}`);
    case "behind":
      return mSource(msg`Behind your account. ${{ seen: seen(sync) }}`);
    case "held":
      return mSource(msg`Sync held. ${{ checked: checked(sync.checkedAt) }}`);
    case "unreachable":
      return mSource(
        msg`Cannot reach your CoCode account. ${{ checked: checked(sync.checkedAt) }}`,
      );
    default: {
      const unhandled: never = sync;
      return unhandled;
    }
  }
}

export function buildEnvironments(
  data: SharedContextAccountData,
  context: PageContext,
  projects: PanelContext["projects"],
  names: Names,
): Environments {
  const overview = data.overview;
  const bindingStatus = {
    bound: { label: msg("Linked"), tone: "success" },
    "relink-required": { label: msg("Needs relink"), tone: "warning" },
    revoked: { label: msg("Revoked"), tone: "neutral" },
  } satisfies Record<EnvironmentBindingView["state"], Status>;
  const connection = {
    "not-connected": { label: msg("Not connected from this device"), tone: "neutral" },
    "no-settings-access": { label: msg("Connected without settings access"), tone: "warning" },
    "settings-access": { label: msg("Connected"), tone: "success" },
  } satisfies Record<Reach, Status>;
  const rows = overview.environments.map((binding): EnvironmentRow => {
    const id = binding.environmentId;
    const name = names.environment(id);
    const blocked = accessBlocker(context.environments, id);
    const project = projects.find((item) => item.environmentId === id);
    const check: EnvironmentCheck =
      blocked === null && project !== undefined
        ? {
            kind: "ready",
            label: msg("Check"),
            name: `Check ${name}`,
            target: {
              environmentId: id,
              name,
              projectId: project.localProjectId,
              accountId: overview.accountId,
            },
          }
        : {
            kind: "blocked",
            label: msg("Check"),
            name: `Check ${name}`,
            reason: blocked ?? `No project on ${name}.`,
          };
    const status = context.checks.get(id);
    const access = reach(context.environments, id);
    const sync = deriveEnvironmentSync(binding, overview, status, context.checkTimes);
    const freshness = syncText(sync, context.formatTime);
    const checkedAt = context.checkTimes.checkedAt.get(id);
    const checkTime =
      checkedAt === undefined || "checkedAt" in sync
        ? null
        : `${LABELS.checked(context.formatTime(checkedAt))}.`;
    const active = overview.links.filter(
      (link) => link.environmentId === id && link.state === "active",
    );
    const detail = {
      bound:
        freshness ??
        (status === undefined && check.kind === "ready" ? "Check it to see its sync state." : null),
      "relink-required": [
        RELINK_STEPS,
        ...(active.length === 0 ? [] : ["Unlink its projects to stop new capture."]),
        ...(freshness === null ? [] : [freshness]),
      ].join(" "),
      revoked:
        "This environment no longer shares with your account. Link it again in CoCode Connect to share from it.",
    } satisfies Record<EnvironmentBindingView["state"], string | null>;
    return {
      key: id,
      name,
      binding: binding.state,
      status: bindingStatus[binding.state],
      connection: connection[access],
      detail: detail[binding.state],
      sync,
      check,
      local: olderThanConnection(
        localCheck(status, context.failed.get(id), overview, name, blocked, checkTime),
        access === "not-connected",
      ),
      unlink:
        binding.state === "relink-required"
          ? active.map((link) =>
              unlinkAction(link, `${names.checkout(id, link.localProjectId)} on ${name}`),
            )
          : [],
    };
  });
  return {
    title: SECTION_TITLES.environments,
    meaning:
      "Each environment on your account keeps a local copy of all your shared context. Agents there read only the projects that are linked on that environment. Account controls work while your environments are offline. Check an environment to see its uploads and held data.",
    rows,
    empty: rows.length === 0 ? "No environment is linked to your account yet." : null,
  };
}
