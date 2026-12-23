import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type {
  EnvironmentBindingView,
  ExposureGrant,
  ExposureTarget,
  ProjectLink,
} from "@cocode/contracts/sharedContext";
import { mSource, msg } from "gt-i18n";
import type { EnvironmentAccess } from "../sharedContextFlow.ts";
import {
  choice,
  control,
  currentWorkSelection,
  exposureKey,
  field,
  json,
  renameProjectForm,
  topicLabel,
  type PanelContext,
  type PanelForm,
} from "../sharedContextPanel.ts";
import type { SharedContextAccountData } from "../sharedContextState.ts";
import type {
  DestinationCandidate,
  DestinationChoices,
  DestinationRow,
  Destinations,
  LinkRow,
  PageContext,
  Projects,
  RowAction,
  Status,
} from "./model.ts";
import {
  CAPTURE_UPLOADS,
  NO_ACCOUNT_ENVIRONMENT,
  SECTION_TITLES,
  accountEnvironmentIds,
  destinationLabel,
  environmentLabel,
  formAction,
  moveLinkText,
  named,
  plural,
  type Names,
} from "./shared.ts";
import { memoryForm } from "./records.ts";
import { THREAD_CAPTURE_COPY } from "./vocabulary.ts";

const WHILE_LINKED = "It receives eligible shared context while its project is linked.";
const NOT_LINKED_YET = "It receives shared context only after you link its project.";

export function unlinkAction(link: ProjectLink, place: string): RowAction {
  return named(
    `Unlink ${place}`,
    control(
      "Unlink",
      {
        _tag: "unlink-project",
        environmentId: link.environmentId,
        localProjectId: link.localProjectId,
        expectedGeneration: link.generation,
      },
      `Unlink ${place}? New capture and brief delivery stop. ${THREAD_CAPTURE_COPY.unlink}`,
    ),
  );
}

function bindingStop(
  binding: EnvironmentBindingView["state"] | undefined,
  environment: string,
): { readonly status: Status; readonly detail: string } | null {
  switch (binding) {
    case "bound":
      return null;
    case "relink-required":
      return {
        status: { label: msg("Stopped · environment needs relink"), tone: "warning" },
        detail: mSource(
          msg`${{ environment }} must be linked again before this checkout shares new work.`,
        ),
      };
    case "revoked":
      return {
        status: { label: msg("Stopped · environment no longer linked"), tone: "warning" },
        detail: mSource(
          msg`${{ environment }} no longer shares with your account. Link it again in CoCode Connect to share from this checkout.`,
        ),
      };
    case undefined:
      return {
        status: { label: msg("Stopped · environment not linked"), tone: "neutral" },
        detail: mSource(msg`${{ environment }} is not linked to your account.`),
      };
    default: {
      const unhandled: never = binding;
      return unhandled;
    }
  }
}

export function buildProjects(
  data: SharedContextAccountData,
  projects: PanelContext["projects"],
  names: Names,
): Projects {
  const overview = data.overview;
  const shared = overview.sharedProjects;
  const accountIds = accountEnvironmentIds(overview.environments);
  const linkable = projects.filter((project) => accountIds.has(project.environmentId));
  const activeLink = (project: PanelContext["projects"][number]) =>
    overview.links.find(
      (link) =>
        link.state === "active" &&
        link.environmentId === project.environmentId &&
        link.localProjectId === project.localProjectId,
    );
  const chosen = (values: Readonly<Record<string, string>>) =>
    linkable.find(
      (project) => json([project.environmentId, project.localProjectId]) === values.local,
    );
  const linkForm: PanelForm = {
    title: msg("Link a project"),
    description: msg("Choose each link yourself. Capture and sharing stay separate controls."),
    submitLabel: msg("Link project"),
    fields: [
      choice(
        "local",
        "Project on an environment",
        linkable.map((project) => {
          const current = activeLink(project);
          return {
            value: json([project.environmentId, project.localProjectId]),
            label: `${project.name} · ${names.environment(project.environmentId)}${current === undefined ? "" : ` (linked to ${names.project(current.sharedProjectId)})`}`,
          };
        }),
      ),
      choice(
        "shared",
        "Shared project",
        shared.map((project) => ({ value: project.sharedProjectId, label: project.name })),
      ),
    ],
    confirm: (values) => {
      const local = chosen(values);
      if (local === undefined) return null;
      const current = activeLink(local);
      return current === undefined || current.sharedProjectId === values.shared
        ? null
        : moveLinkText(
            `${local.name} on ${names.environment(local.environmentId)}`,
            names.project(current.sharedProjectId),
            shared.find((project) => project.sharedProjectId === values.shared)?.name ??
              "another shared project",
          );
    },
    command: (values) => {
      const local = chosen(values);
      const existing = overview.links.find(
        (link) =>
          link.environmentId === local?.environmentId &&
          link.localProjectId === local?.localProjectId,
      );
      return {
        _tag: "confirm-project-link",
        environmentId: local?.environmentId,
        localProjectId: local?.localProjectId,
        sharedProjectId: values.shared,
        expectedGeneration: existing?.generation ?? null,
      };
    },
  };
  const linkRow = (link: ProjectLink): LinkRow => {
    const checkout = names.checkout(link.environmentId, link.localProjectId);
    const environment = names.environment(link.environmentId);
    const place = `${checkout} on ${environment}`;
    const common = {
      key: json([link.environmentId, link.localProjectId]),
      checkout,
      environment,
      path:
        projects.find(
          (item) =>
            item.environmentId === link.environmentId &&
            item.localProjectId === link.localProjectId,
        )?.path ?? null,
    };
    if (link.state !== "active")
      return {
        ...common,
        state: link.state,
        status:
          link.state === "replaced"
            ? { label: msg("Replaced by a newer link"), tone: "neutral" }
            : { label: msg("Unlinked"), tone: "neutral" },
        detail: msg(
          "History from this checkout stays until you delete it. Use Link project to link this checkout again.",
        ),
      };
    const selected = currentWorkSelection(data, link)?.workScopeId ?? null;
    const stopped = bindingStop(
      overview.environments.find((binding) => binding.environmentId === link.environmentId)?.state,
      environment,
    );
    const paused = overview.controls.capturePaused;
    return {
      ...common,
      state: "active",
      status: !link.captureEnabled
        ? { label: msg("Capture off"), tone: "neutral" }
        : paused
          ? { label: msg("Paused for the whole account"), tone: "warning" }
          : (stopped?.status ?? { label: msg("Capture on"), tone: "success" }),
      detail: stopped?.detail ?? null,
      capture: {
        checked: link.captureEnabled,
        name: `Capture for ${place}`,
        intent: control(
          link.captureEnabled ? "Pause capture" : "Turn on capture",
          {
            _tag: "set-capture",
            target: {
              _tag: "link",
              environmentId: link.environmentId,
              localProjectId: link.localProjectId,
            },
            enabled: !link.captureEnabled,
          },
          link.captureEnabled
            ? undefined
            : `Turn on capture for ${place}? ${paused ? "Capture is paused for the whole account, so it starts only after you resume it. " : ""}${CAPTURE_UPLOADS}`,
        ),
      },
      workScope: {
        label:
          selected === null
            ? msg("Topic: automatic (matches branch)")
            : mSource(
                msg`Topic: ${{ topic: topicLabel(data, selected) ?? msg("a chosen topic") }}`,
              ),
        choose: named(`Choose topic for ${place}`, {
          kind: "work-scope",
          label: msg("Choose topic"),
          link,
          after: null,
        }),
        clear:
          selected === null
            ? null
            : named(
                `Clear topic for ${place}`,
                control(
                  "Clear topic",
                  {
                    _tag: "set-work-scope",
                    environmentId: link.environmentId,
                    localProjectId: link.localProjectId,
                    expectedGeneration: link.generation,
                    workScopeId: null,
                  },
                  "Clear the topic? Automatic uses a topic only when exactly one topic matches the branch. Otherwise agents get project context.",
                ),
              ),
      },
      unlink: unlinkAction(link, place),
      moreName: `More actions: ${place}`,
    };
  };
  return {
    title: SECTION_TITLES.projects,
    meaning: "A shared project collects memories and plans from the checkouts you link to it.",
    create: formAction("Create shared project", {
      title: msg("Create a shared project"),
      description: msg(
        "A shared project stays until you use Delete project history, which removes it and unlinks its checkouts. Link each project you want to share yourself.",
      ),
      submitLabel: msg("Create project"),
      fields: [field("name", "Name")],
      command: (values) => ({ _tag: "create-shared-project", name: values.name }),
    }),
    link:
      shared.length === 0 || linkable.length === 0 ? null : formAction("Link project", linkForm),
    linkHint:
      shared.length === 0
        ? msg("Create a shared project first.")
        : accountIds.size === 0
          ? NO_ACCOUNT_ENVIRONMENT
          : linkable.length === 0
            ? msg("Open a project on an environment that is linked to your account.")
            : null,
    rows: shared.map((project) => {
      const links = overview.links.filter(
        (link) => link.sharedProjectId === project.sharedProjectId,
      );
      const active = links.filter((link) => link.state === "active").length;
      return {
        key: project.sharedProjectId,
        name: project.name,
        summary:
          active === 0
            ? msg("No linked checkouts")
            : plural(active, "linked checkout", "linked checkouts"),
        moreName: `More actions: ${project.name}`,
        links: links.map(linkRow),
        rename:
          overview.capabilities?.renameSharedProject === true
            ? named(
                `Rename ${project.name}`,
                formAction("Rename project", renameProjectForm(project)),
              )
            : null,
        addMemory: named(
          `Add memory to ${project.name}`,
          formAction(
            "Add memory",
            memoryForm({ kind: "project", sharedProjectId: project.sharedProjectId }, data),
          ),
        ),
        deleteHistory: named(`Delete history of ${project.name}`, {
          kind: "delete",
          label: msg("Delete project history"),
          scope: { _tag: "shared-project", sharedProjectId: project.sharedProjectId },
        }),
      };
    }),
    empty: shared.length === 0 ? "No shared projects yet." : null,
  };
}

type ProjectLinkState = "linked" | "not-linked" | "unknown";

interface Sharing {
  readonly enabled: boolean;
  readonly status: Status;
  readonly project: ProjectLinkState;
}

function projectLinkState(
  candidate: DestinationCandidate | null,
  links: ReadonlyArray<ProjectLink>,
): ProjectLinkState {
  if (candidate === null || candidate.localProjectId === null) return "unknown";
  return links.some(
    (link) =>
      link.state === "active" &&
      link.environmentId === candidate.target.environmentId &&
      link.localProjectId === candidate.localProjectId,
  )
    ? "linked"
    : "not-linked";
}

function granted(grant: ExposureGrant, project: ProjectLinkState): Sharing {
  if (!grant.enabled)
    return { enabled: false, status: { label: msg("Sharing off"), tone: "neutral" }, project };
  switch (project) {
    case "linked":
      return { enabled: true, status: { label: msg("Sharing on"), tone: "success" }, project };
    case "not-linked":
      return {
        enabled: true,
        status: { label: msg("Sharing on · project not linked"), tone: "warning" },
        project,
      };
    case "unknown":
      return { enabled: true, status: { label: msg("Sharing on"), tone: "neutral" }, project };
    default: {
      const unhandled: never = project;
      return unhandled;
    }
  }
}

function defaultSharing(target: ExposureTarget, project: ProjectLinkState): Sharing {
  if (project === "not-linked")
    return {
      enabled: false,
      status: { label: msg("Not shared · project not linked"), tone: "neutral" },
      project,
    };
  return target._tag === "thread" && project === "linked"
    ? {
        enabled: true,
        status: {
          label: msg("On by default for your own turns, off in guest-shared threads"),
          tone: "success",
        },
        project,
      }
    : { enabled: false, status: { label: msg("Not shared"), tone: "neutral" }, project };
}

function destinationRow(
  target: ExposureTarget,
  title: string,
  environments: ReadonlyArray<EnvironmentAccess>,
  { enabled, status, project }: Sharing,
): DestinationRow {
  const environment = environmentLabel(environments, target.environmentId);
  const place = `“${title}” on ${environment}`;
  return {
    key: exposureKey(target),
    kind: target._tag,
    kindLabel: target._tag === "thread" ? msg("Thread") : msg("Scheduled task"),
    label: title,
    environment,
    status,
    sharing: {
      checked: enabled,
      name: `Sharing for ${place}`,
      intent: control(
        enabled ? "Turn sharing off" : "Turn sharing on",
        { _tag: "set-exposure", target, enabled: !enabled },
        enabled
          ? undefined
          : `Turn sharing on for ${place}? ${project === "not-linked" ? NOT_LINKED_YET : WHILE_LINKED}`,
      ),
    },
  };
}

export function buildDestinations(
  data: SharedContextAccountData,
  context: PageContext,
  names: Names,
): Destinations {
  const rows = data.overview.controls.exposures.map((exposure) =>
    destinationRow(
      exposure.target,
      names.title(exposure.target),
      context.environments,
      granted(
        exposure,
        projectLinkState(context.destination(exposure.target), data.overview.links),
      ),
    ),
  );
  return {
    title: SECTION_TITLES.destinations,
    meaning:
      "A thread or scheduled task receives shared context only while its project is linked. Your own turns in a linked project's threads receive it unless you turn sharing off. Scheduled tasks and guest-shared threads receive it only after you turn sharing on.",
    add: "Add destination",
    rows,
    empty:
      rows.length === 0
        ? "No sharing changes yet. Add a thread or scheduled task to change its sharing."
        : null,
  };
}

function nothingToChoose(
  accountIds: ReadonlySet<EnvironmentId>,
  environments: ReadonlyArray<EnvironmentAccess>,
): string {
  if (accountIds.size === 0) return NO_ACCOUNT_ENVIRONMENT;
  const away = [...accountIds]
    .filter((id) => environments.find((item) => item.environmentId === id)?.connected !== true)
    .map((id) => environmentLabel(environments, id));
  const lead =
    away.length === accountIds.size
      ? "Connect to an environment from this device to list its threads and scheduled tasks."
      : "No threads or scheduled tasks yet.";
  return away.length === 0
    ? lead
    : mSource(
        msg`${{ lead }} Not connected from this device: ${{ environments: away.join(", ") }}.`,
      );
}

export const DESTINATION_CHOICE_CAP = 40;

export function chooseDestinations(input: {
  readonly candidates: ReadonlyArray<DestinationCandidate>;
  readonly environments: ReadonlyArray<EnvironmentAccess>;
  readonly accountEnvironments: ReadonlyArray<EnvironmentBindingView>;
  readonly exposures: ReadonlyArray<ExposureGrant>;
  readonly links: ReadonlyArray<ProjectLink>;
  readonly query: string;
  readonly cap: number;
}): DestinationChoices {
  const query = input.query.trim();
  const needle = query.toLowerCase();
  const accountIds = accountEnvironmentIds(input.accountEnvironments);
  const onAccount = input.candidates.filter((candidate) =>
    accountIds.has(candidate.target.environmentId),
  );
  const candidates = [
    ...onAccount.filter((candidate) => candidate.target._tag === "scheduled-task"),
    ...onAccount.filter((candidate) => candidate.target._tag !== "scheduled-task"),
  ];
  const matches = candidates.filter(
    (candidate) =>
      candidate.title.toLowerCase().includes(needle) ||
      environmentLabel(input.environments, candidate.target.environmentId)
        .toLowerCase()
        .includes(needle),
  );
  if (matches.length === 0)
    return {
      groups: [],
      more: null,
      empty:
        candidates.length === 0
          ? nothingToChoose(accountIds, input.environments)
          : `No thread or scheduled task matches “${query}”.`,
    };
  const grants = new Map(
    input.exposures.map((exposure) => [exposureKey(exposure.target), exposure]),
  );
  const groups = new Map<EnvironmentId, DestinationRow[]>();
  for (const candidate of matches.slice(0, input.cap)) {
    const options = groups.get(candidate.target.environmentId) ?? [];
    const grant = grants.get(exposureKey(candidate.target));
    const project = projectLinkState(candidate, input.links);
    options.push(
      destinationRow(
        candidate.target,
        destinationLabel(candidate.target, candidate.title),
        input.environments,
        grant === undefined ? defaultSharing(candidate.target, project) : granted(grant, project),
      ),
    );
    groups.set(candidate.target.environmentId, options);
  }
  return {
    groups: [...groups].map(([environmentId, options]) => ({
      environmentId,
      label: environmentLabel(input.environments, environmentId),
      options,
    })),
    more:
      matches.length > input.cap
        ? `${matches.length - input.cap} more. Search to narrow the list.`
        : null,
    empty: null,
  };
}
