import type {
  AccountId,
  DistillProfile,
  EnvironmentBindingView,
  ImportGrant,
  ImportGrantId,
  ProviderRootGrant,
  ProviderRootKind,
  RunState,
  UserControlCommand,
} from "@cocode/contracts/sharedContext";
import type { SharedContextStatusResult } from "@cocode/contracts/sharedContextRpc";
import {
  choice,
  control,
  field,
  json,
  type PanelAction,
  type PanelChoice,
  type PanelContext,
} from "../sharedContextPanel.ts";
import type { SharedContextAccountData } from "../sharedContextState.ts";
import type {
  ClearHeld,
  DayDream,
  EnvironmentCheck,
  EnvironmentRow,
  Environments,
  FolderRow,
  Imports,
  LocalCheck,
  PageContext,
  Status,
  Tone,
} from "./model.ts";
import {
  SECTION_TITLES,
  accessBlocker,
  formAction,
  limitsText,
  modelName,
  named,
  paging,
  plural,
  reach,
  type Names,
  type Reach,
} from "./shared.ts";
import { unlinkAction } from "./projects.ts";

const DAY_DREAM_MEANING =
  "Each night, day dream turns captured work into suggested memories and plan updates. Nothing changes until you review it.";
function folderForm(kind: ProviderRootKind, environments: ReadonlyArray<PanelChoice>): PanelAction {
  const source = { claude: "Claude", codex: "Codex", configured: "Markdown" }[kind];
  const contents =
    kind === "configured"
      ? choice(
          "markdownKind",
          "Markdown content",
          [
            { value: "memory", label: "Memory suggestions" },
            { value: "plan", label: "Plan suggestions" },
          ],
          "memory",
        )
      : choice(
          "layout",
          "Folder contents",
          [
            { value: "home", label: `Whole ${source} home` },
            { value: "memory", label: "Memories only" },
            { value: "plans", label: "Plans only" },
          ],
          "home",
        );
  return formAction(`${source} folder`, {
    title: `Approve a ${source} folder`,
    description:
      "CoCode scans only the folder you approve. You review every file before it is imported.",
    submitLabel: "Approve folder",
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
  names: Names,
): Imports {
  const overview = data.overview;
  const environmentIds = [
    ...new Set([
      ...overview.environments
        .filter((binding) => binding.state !== "revoked")
        .map((binding) => binding.environmentId),
      ...context.environments.map((environment) => environment.environmentId),
    ]),
  ];
  const environments = environmentIds.map((id) => ({ value: id, label: names.environment(id) }));
  const roots = overview.controls.providerRoots;
  const sourceLabel = (root: ProviderRootGrant) => {
    if (root.kind === "configured")
      return root.markdownKind === "plan"
        ? "Markdown plan suggestions"
        : "Markdown memory suggestions";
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
          status: { label: "Approved", tone: "success" },
          review: {
            ...named(`Review files: ${title}`, { kind: "scan", label: "Review files", root }),
            blocked:
              accessBlocker(context.environments, root.environmentId) ??
              (overview.links.some(
                (link) => link.state === "active" && link.environmentId === root.environmentId,
              )
                ? null
                : `Link a project on ${names.environment(root.environmentId)} before you import.`),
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
          status: { label: "Revoked", tone: "neutral" },
          review: null,
          revoke: null,
          approveAgain: named(`Approve again: ${title}`, control("Approve again", command(true))),
        };
  };
  const grantStatus = {
    authorized: { label: "Approved, waiting for upload", tone: "info" },
    uploaded: { label: "Imported", tone: "success" },
    revoked: { label: "Revoked", tone: "neutral" },
  } satisfies Record<ImportGrant["state"], Status>;
  return {
    title: SECTION_TITLES.imports,
    meaning:
      "CoCode scans only the folder you approve. You review every file before it is imported. Imported memories and plans stay suggestions until you review them.",
    addFolder: (["claude", "codex", "configured"] as const).map((kind) =>
      folderForm(kind, environments),
    ),
    folders: roots.map(folderRow),
    grants: data.importGrants.map((grant) => ({
      key: grant.importGrantId,
      project: names.project(grant.sharedProjectId),
      detail: `${plural(grant.selections.length, "selected file", "selected files")} from ${names.environment(grant.environmentId)}`,
      state: grant.state,
      status: grantStatus[grant.state],
    })),
    paging: paging("imports", after, data.nextImportGrants),
    detectionLimit:
      "CoCode masks credentials it detects before upload. Detection can miss secrets, so check the reviewed text before you approve an import.",
    empty: roots.length === 0 ? "No approved folders." : null,
  };
}

const sameProfile = (offer: DistillProfile, profile: DistillProfile) =>
  offer.driver === profile.driver &&
  offer.model === profile.model &&
  json(offer.bounds) === json(profile.bounds) &&
  json(offer.qualification) === json(profile.qualification);

function runStatus(state: RunState): Status {
  switch (state._tag) {
    case "pending":
      return {
        label: {
          "routine-disabled": "Waiting: day dream is off",
          "no-profile": "Waiting: no model selected",
          "unqualified-profile": "Waiting: model qualification required",
          "no-eligible-environment": "Waiting for an eligible environment",
          "recovery-hold": "Waiting for account recovery checks",
        }[state.reason],
        tone: "warning",
      };
    case "claimed":
      return { label: "Running on an eligible environment", tone: "info" };
    case "published":
      return { label: "Completed", tone: "success" };
    case "cancelled":
      return { label: "Cancelled", tone: "neutral" };
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
}

export function buildDayDream(
  data: SharedContextAccountData,
  context: PageContext,
  environments: Environments,
): DayDream {
  const routine = data.overview.controls.routine;
  const profile = routine.profile;
  const offers = [
    ...new Map(
      [...context.checks.values()]
        .flatMap((status) =>
          status.availability.kind === "active" &&
          status.availability.accountId === data.overview.accountId
            ? status.distillOffers
            : [],
        )
        .map((offer): [string, DistillProfile] => {
          const offered = {
            driver: offer.driver,
            model: offer.model,
            bounds: offer.bounds,
            qualification: offer.qualification,
          };
          return [json(offered), offered];
        }),
    ).values(),
  ];
  const exact = profile !== null && offers.some((offer) => sameProfile(offer, profile));
  const profiles: ReadonlyArray<DistillProfile> = [
    ...offers,
    ...(profile !== null && profile.qualification !== null && !exact ? [profile] : []),
  ];
  const off = (label: string, blocker: string | null): DayDream["status"] => ({
    label,
    tone: blocker === null ? "neutral" : "warning",
    enabled: false,
    blocker,
  });
  const status: DayDream["status"] = routine.enabled
    ? { label: "On", tone: "success", enabled: true, blocker: null }
    : profile === null
      ? off("Off · no model", "Choose a qualified model to turn on day dream.")
      : profile.qualification === null
        ? off("Off · model not qualified", "Choose a qualified model to turn on day dream.")
        : exact
          ? off("Off", null)
          : context.checks.size === 0
            ? off(
                "Off · model not checked",
                "Find qualified models to confirm that the selected model is available.",
              )
            : off(
                "Off · model unavailable",
                "No checked environment offers the selected model. Day dream never falls back to another model.",
              );
  const targets = environments.rows.flatMap((row) =>
    row.binding === "bound" && row.check.kind === "ready" ? [row.check.target] : [],
  );
  return {
    title: SECTION_TITLES.dayDream,
    meaning: DAY_DREAM_MEANING,
    status,
    schedule: `${routine.schedule.localTime} · ${routine.schedule.timeZone}`,
    model: profile === null ? null : modelName(profile),
    limits: profile === null ? null : limitsText(profile),
    offers:
      context.checks.size === 0
        ? {
            kind: "unchecked",
            hint: "Not checked yet. The check asks each connected environment once.",
          }
        : offers.length === 0
          ? { kind: "none", reason: "No checked environment offers a qualified model." }
          : {
              kind: "available",
              count: offers.length,
              summary: `${plural(offers.length, "qualified model", "qualified models")} found.`,
            },
    findModels: {
      label: "Find qualified models",
      targets,
      skipped: environments.rows.flatMap((row) =>
        row.binding === "relink-required"
          ? [{ environmentId: row.key, reason: `${row.name} needs a relink.` }]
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
    edit: formAction("Schedule and model", {
      title: "Day dream schedule",
      description:
        "Day dream needs a qualified model that runs with no tools, no shell and a temporary workspace. It never falls back to another model. A run waits when no eligible environment is online.",
      submitLabel: "Save schedule",
      fields: [
        field("time", "Local time", routine.schedule.localTime, "time"),
        field("zone", "Time zone", routine.schedule.timeZone),
        choice(
          "profile",
          "Model",
          [
            { value: "none", label: "No model" },
            ...profiles.map((item) => ({ value: json(item), label: modelName(item) })),
          ],
          profile === null ? "none" : json(profile),
        ),
      ],
      command: (values) => ({
        _tag: "set-routine",
        enabled: routine.enabled && values.profile !== "none",
        schedule: { localTime: values.time, timeZone: values.zone },
        profile: profiles.find((item) => json(item) === values.profile) ?? null,
      }),
    }),
    enable:
      routine.enabled || !exact
        ? null
        : control(
            "Enable day dream",
            { _tag: "set-routine", enabled: true, schedule: routine.schedule, profile },
            "Enable day dream with this exact model and its limits? Day dream never falls back to another model.",
          ),
    disable: routine.enabled
      ? control("Disable day dream", {
          _tag: "set-routine",
          enabled: false,
          schedule: routine.schedule,
          profile,
        })
      : null,
    runNow: routine.enabled
      ? control(
          "Run now",
          { _tag: "request-run-now", purpose: "day-dream" },
          "Run day dream now? It joins or waits for an eligible shared run.",
        )
      : null,
    runs: data.overview.runs.map((run) => ({
      key: run.runId,
      title: `Run ${run.dueKey}`,
      status: runStatus(run.state),
      detail: `${plural(run.inputCount, "input", "inputs")} · ${plural(run.joinedRequests, "joined request", "joined requests")}`,
      outcomes: named(`Input outcomes: Run ${run.dueKey}`, {
        kind: "query",
        label: "Input outcomes",
        query: { _tag: "run", runId: run.runId },
      }),
    })),
  };
}

function localCheck(
  status: SharedContextStatusResult | undefined,
  accountId: AccountId,
  name: string,
  blocked: string | null,
): LocalCheck {
  if (status === undefined) return { kind: "unchecked" };
  const uploads = status.uploads;
  const held = uploads.held.map((item) => ({ reason: item.reason, count: item.count }));
  const checked = (
    label: string,
    tone: Tone,
    detail: string,
    clearHeld: ClearHeld | null = null,
  ): LocalCheck => ({ kind: "checked", status: { label, tone }, detail, held, clearHeld });
  const availability = status.availability;
  switch (availability.kind) {
    case "signed-out":
      return checked(
        "Not linked to an account",
        "warning",
        "This environment is not linked to an account.",
      );
    case "relink-required":
      return checked(
        "Needs relink",
        "warning",
        "This environment must be linked again before it shares new work. Relink is not available yet.",
      );
    case "held":
      return checked(
        "Local data held",
        "warning",
        `Local shared data is held: ${availability.reason}. Clearing it discards pending uploads. Cloud history stays.`,
        {
          label: "Clear held data",
          name: `Clear held data on ${name}`,
          confirmation: `Clear held local data on ${name}? Pending uploads are discarded. Cloud history stays.`,
          accountId: availability.accountId,
          blocked,
        },
      );
    case "active": {
      if (availability.accountId !== accountId)
        return checked(
          "Linked to another account",
          "warning",
          "This environment shares with a different account.",
        );
      const mode = {
        "snapshot-needed": { label: "Preparing account history", tone: "info" },
        reconciling: { label: "Checking account settings", tone: "info" },
        current: { label: "In sync", tone: "success" },
        "relay-unreachable": { label: "Offline, changes waiting", tone: "warning" },
      } satisfies Record<typeof availability.mode, Status>;
      return checked(
        mode[availability.mode].label,
        mode[availability.mode].tone,
        `${plural(uploads.pending, "upload", "uploads")} waiting, ${uploads.rejected} rejected, ${held.reduce((sum, item) => sum + item.count, 0)} held.`,
      );
    }
    default: {
      const unhandled: never = availability;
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
    bound: { label: "Linked", tone: "success" },
    "relink-required": { label: "Needs relink", tone: "warning" },
    revoked: { label: "Revoked", tone: "neutral" },
  } satisfies Record<EnvironmentBindingView["state"], Status>;
  const connection = {
    offline: { label: "Offline", tone: "neutral" },
    "no-settings-access": { label: "Connected without settings access", tone: "warning" },
    "settings-access": { label: "Connected", tone: "success" },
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
            label: "Check",
            name: `Check ${name}`,
            target: { environmentId: id, name, projectId: project.localProjectId },
          }
        : {
            kind: "blocked",
            label: "Check",
            name: `Check ${name}`,
            reason: blocked ?? `No project on ${name}.`,
          };
    const last = binding.lastSyncedRevision;
    const freshness =
      last === null
        ? "Not synced yet."
        : last >= overview.revision
          ? "In sync with your account."
          : `${plural(overview.revision - last, "account change", "account changes")} behind.`;
    const active = overview.links.filter(
      (link) => link.environmentId === id && link.state === "active",
    );
    const detail = {
      bound: freshness,
      "relink-required": `Relink is not available yet. ${active.length === 0 ? "" : "Unlink its projects to stop new capture. "}${freshness}`,
      revoked: "This environment no longer shares with your account.",
    } satisfies Record<EnvironmentBindingView["state"], string>;
    return {
      key: id,
      name,
      binding: binding.state,
      status: bindingStatus[binding.state],
      connection: connection[reach(context.environments, id)],
      detail: detail[binding.state],
      check,
      local: localCheck(context.checks.get(id), overview.accountId, name, blocked),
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
      "Account controls work while your environments are offline. Check an environment to see its uploads and held data.",
    rows,
    empty: rows.length === 0 ? "No environment is linked to your account yet." : null,
  };
}
