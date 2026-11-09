import type { EnvironmentId } from "@cocode/contracts";
import type { ExposureGrant, ExposureTarget, ProjectLink } from "@cocode/contracts/sharedContext";
import type { EnvironmentAccess } from "../sharedContextFlow.ts";
import {
  choice,
  control,
  currentWorkSelection,
  exposureKey,
  field,
  json,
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
  SECTION_TITLES,
  destinationLabel,
  environmentLabel,
  formAction,
  named,
  plural,
  reach,
  type Names,
} from "./shared.ts";
import { memoryForm } from "./records.ts";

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
      `Unlink ${place}? New capture and brief delivery stop. Retained history stays until you delete it.`,
    ),
  );
}

export function buildProjects(
  data: SharedContextAccountData,
  context: PageContext,
  projects: PanelContext["projects"],
  names: Names,
): Projects {
  const overview = data.overview;
  const shared = overview.sharedProjects;
  const linkForm: PanelForm = {
    title: "Link a project",
    description: "Choose each link yourself. Capture and sharing stay separate controls.",
    submitLabel: "Link project",
    fields: [
      choice(
        "local",
        "Project on an environment",
        projects.map((project) => ({
          value: json([project.environmentId, project.localProjectId]),
          label: `${project.name} · ${names.environment(project.environmentId)}`,
        })),
      ),
      choice(
        "shared",
        "Shared project",
        shared.map((project) => ({ value: project.sharedProjectId, label: project.name })),
      ),
    ],
    command: (values) => {
      const local = projects.find(
        (project) => json([project.environmentId, project.localProjectId]) === values.local,
      );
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
            ? { label: "Replaced by a newer link", tone: "neutral" }
            : { label: "Unlinked", tone: "neutral" },
        detail:
          "History from this checkout stays until you delete it. Use Link project to link this checkout again.",
      };
    const selected = currentWorkSelection(data, link)?.workScopeId ?? null;
    const snapshot =
      selected === null
        ? undefined
        : data.records.find(
            (item) =>
              item.body._tag === "working-snapshot" &&
              item.body.workScope.sharedProjectId === link.sharedProjectId &&
              item.body.workScope.workScopeId === selected,
          );
    const offline = reach(context.environments, link.environmentId) === "offline";
    const relink =
      overview.environments.find((binding) => binding.environmentId === link.environmentId)
        ?.state === "relink-required";
    const paused = overview.controls.capturePaused;
    return {
      ...common,
      state: "active",
      status: !link.captureEnabled
        ? { label: "Capture off", tone: "neutral" }
        : paused
          ? { label: "Paused for the whole account", tone: "warning" }
          : relink
            ? { label: "Stopped · environment needs relink", tone: "warning" }
            : { label: "Capture on", tone: "success" },
      detail: relink
        ? `${environment} must be linked again before this checkout shares new work.`
        : offline && link.captureEnabled
          ? `Capture waits for ${environment} to reconnect.`
          : null,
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
            ? "Work scope: automatic exact-branch matching"
            : snapshot?.body._tag === "working-snapshot"
              ? `Work scope: ${snapshot.body.workScope.label}`
              : "Work scope: selected task",
        choose: named(`Choose work scope for ${place}`, {
          kind: "work-scope",
          label: "Choose work scope",
          link,
          after: null,
        }),
        clear:
          selected === null
            ? null
            : named(
                `Clear work selection for ${place}`,
                control(
                  "Clear work selection",
                  {
                    _tag: "set-work-scope",
                    environmentId: link.environmentId,
                    localProjectId: link.localProjectId,
                    expectedGeneration: link.generation,
                    workScopeId: null,
                  },
                  "Clear this task choice? Automatic matching attaches only one exact branch match. Missing or ambiguous branches keep project context.",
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
      title: "Create a shared project",
      description:
        "A shared project stays until you use Delete project history, which removes it and unlinks its checkouts. You cannot rename it yet. Link each project you want to share yourself.",
      submitLabel: "Create project",
      fields: [field("name", "Name")],
      command: (values) => ({ _tag: "create-shared-project", name: values.name }),
    }),
    link:
      shared.length === 0 || projects.length === 0 ? null : formAction("Link project", linkForm),
    linkHint:
      shared.length === 0
        ? "Create a shared project first."
        : projects.length === 0
          ? "Open a project on one of your environments first."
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
            ? "No linked checkouts"
            : plural(active, "linked checkout", "linked checkouts"),
        moreName: `More actions: ${project.name}`,
        links: links.map(linkRow),
        addMemory: named(
          `Add memory to ${project.name}`,
          formAction(
            "Add memory",
            memoryForm({ kind: "project", sharedProjectId: project.sharedProjectId }, data),
          ),
        ),
        deleteHistory: named(`Delete history of ${project.name}`, {
          kind: "delete",
          label: "Delete project history",
          scope: { _tag: "shared-project", sharedProjectId: project.sharedProjectId },
        }),
      };
    }),
    empty: shared.length === 0 ? "No shared projects yet." : null,
  };
}

interface Sharing {
  readonly enabled: boolean;
  readonly status: Status;
}

const granted = (grant: ExposureGrant): Sharing =>
  grant.enabled
    ? { enabled: true, status: { label: "Sharing on", tone: "success" } }
    : { enabled: false, status: { label: "Sharing off", tone: "neutral" } };

function defaultSharing(
  candidate: DestinationCandidate,
  links: ReadonlyArray<ProjectLink>,
): Sharing {
  if (candidate.target._tag === "scheduled-task")
    return { enabled: false, status: { label: "Not shared", tone: "neutral" } };
  const linked = links.some(
    (link) =>
      link.state === "active" &&
      link.environmentId === candidate.target.environmentId &&
      link.localProjectId === candidate.localProjectId,
  );
  return linked
    ? { enabled: true, status: { label: "Sharing on by default", tone: "success" } }
    : { enabled: false, status: { label: "Not shared · project not linked", tone: "neutral" } };
}

function destinationRow(
  target: ExposureTarget,
  title: string,
  environments: ReadonlyArray<EnvironmentAccess>,
  { enabled, status }: Sharing,
): DestinationRow {
  const environment = environmentLabel(environments, target.environmentId);
  const place = `“${title}” on ${environment}`;
  return {
    key: exposureKey(target),
    kind: target._tag,
    kindLabel: target._tag === "thread" ? "Thread" : "Scheduled task",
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
          : `Turn sharing on for ${place}? It can then receive eligible shared context from your account archive.`,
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
      granted(exposure),
    ),
  );
  return {
    title: SECTION_TITLES.destinations,
    meaning:
      "Threads in a linked project receive shared context unless you turn sharing off. Scheduled tasks and guest-shared threads receive it only after you turn sharing on.",
    add: "Add destination",
    rows,
    empty:
      rows.length === 0
        ? "No sharing changes yet. Add a thread or scheduled task to change its sharing."
        : null,
  };
}

function nothingToChoose(environments: ReadonlyArray<EnvironmentAccess>): string {
  if (environments.length === 0) return "Link an environment to your account first.";
  const offline = environments
    .filter((environment) => !environment.connected)
    .map((environment) => `${environment.name} is offline.`);
  const lead =
    offline.length === environments.length
      ? "No environment is connected."
      : "No threads or scheduled tasks yet.";
  return [lead, ...offline].join(" ");
}

export function chooseDestinations(input: {
  readonly candidates: ReadonlyArray<DestinationCandidate>;
  readonly environments: ReadonlyArray<EnvironmentAccess>;
  readonly exposures: ReadonlyArray<ExposureGrant>;
  readonly links: ReadonlyArray<ProjectLink>;
  readonly query: string;
  readonly cap: number;
}): DestinationChoices {
  const query = input.query.trim();
  const needle = query.toLowerCase();
  const matches = input.candidates.filter(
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
        input.candidates.length === 0
          ? nothingToChoose(input.environments)
          : `No thread or scheduled task matches “${query}”.`,
    };
  const grants = new Map(
    input.exposures.map((exposure) => [exposureKey(exposure.target), exposure]),
  );
  const groups = new Map<EnvironmentId, DestinationRow[]>();
  for (const candidate of matches.slice(0, input.cap)) {
    const options = groups.get(candidate.target.environmentId) ?? [];
    const grant = grants.get(exposureKey(candidate.target));
    options.push(
      destinationRow(
        candidate.target,
        destinationLabel(candidate.target, candidate.title),
        input.environments,
        grant === undefined ? defaultSharing(candidate, input.links) : granted(grant),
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
