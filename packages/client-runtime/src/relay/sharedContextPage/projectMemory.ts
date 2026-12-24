import type { EnvironmentId, ProjectId } from "@cocode/contracts/baseSchemas";
import type {
  AccountId,
  AccountOverview,
  ControlRequestId,
  LinkGeneration,
  SharedProject,
  SharedProjectId,
} from "@cocode/contracts/sharedContext";
import { maskCredentials } from "@cocode/shared/sharedContext/capture";
import { msg } from "gt-i18n";
import type { Step } from "../sharedContextFlow.ts";
import { choice, field, type PanelForm } from "../sharedContextPanel.ts";
import { projectLessonForm } from "./records.ts";
import { formAction } from "./shared.ts";

type Checkout = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
};
export interface RememberProjectMemory extends Checkout {
  readonly kind: "remember";
  readonly label: string;
  readonly statement: string;
}

export interface Destination extends Checkout {
  readonly generation: LinkGeneration | null;
  readonly bindingId: string | undefined;
}

export type ProjectApproval =
  | {
      readonly kind: "link";
      readonly accountId: AccountId;
      readonly checkout: Destination;
      readonly statement: string;
    }
  | {
      readonly kind: "save";
      readonly accountId: AccountId;
      readonly checkout: Destination | null;
      readonly request: { readonly requestId: ControlRequestId; readonly statement: string } | null;
    };

const MAX_STATEMENT_CODE_POINTS = 400;

export const maskedProjectMemory = (text: string) =>
  maskCredentials(text, { detectors: [], marks: [] }).text;

const SHARED_RUN = 6;

function hideRunsOf(hidden: ReadonlyArray<string>, selected: string): string {
  const spaced = (text: string) => text.replace(/\s/g, " ");
  const runs = new Set(
    hidden
      .map(spaced)
      .flatMap((text) =>
        Array.from({ length: Math.max(1, text.length - SHARED_RUN + 1) }, (_, start) =>
          text.slice(start, start + SHARED_RUN),
        ),
      ),
  );
  const text = spaced(selected);
  let shown = "";
  let hiddenThrough = 0;
  for (let start = 0; start < text.length; start += 1) {
    for (let end = start + 1; end <= Math.min(text.length, start + SHARED_RUN); end += 1)
      if (runs.has(text.slice(start, end))) hiddenThrough = Math.max(hiddenThrough, end);
    shown += start < hiddenThrough ? "*" : selected[start];
  }
  return shown;
}

export function rememberProjectMemory(
  checkout: Checkout,
  text: string,
  selection?: string,
): RememberProjectMemory {
  const selected = selection?.trim();
  const { text: masked, ranges } = maskCredentials(text, { detectors: [], marks: [] });
  const start = selected ? text.indexOf(selected) : -1;
  const excerpt = selected
    ? start === -1
      ? maskedProjectMemory(
          hideRunsOf(
            ranges.map((range) => text.slice(range.start, range.end)),
            selected,
          ),
        )
      : masked.slice(start, start + selected.length)
    : (masked.trimStart().match(/^[^\r\n]*?(?:[.!?](?=\s)|$)/mu)?.[0] ?? "");
  const statement = Array.from(excerpt.slice(0, MAX_STATEMENT_CODE_POINTS * 2))
    .slice(0, MAX_STATEMENT_CODE_POINTS)
    .join("")
    .trim();
  return {
    kind: "remember",
    label: msg("Remember for this project"),
    projectId: checkout.projectId,
    environmentId: checkout.environmentId,
    statement,
  };
}

function checkoutLink(overview: AccountOverview, checkout: Checkout) {
  return overview.links.find(
    (link) =>
      link.environmentId === checkout.environmentId && link.localProjectId === checkout.projectId,
  );
}

type LinkApproval = Extract<ProjectApproval, { kind: "link" }>;

export function linkMemoryForm(
  approval: LinkApproval,
  projects: ReadonlyArray<Pick<SharedProject, "sharedProjectId" | "name">>,
  created?: SharedProjectId,
): PanelForm {
  const { checkout } = approval;
  return {
    key: created === undefined ? "choose-project" : "link-created-project",
    title: msg("Link this project"),
    description: msg(
      "Choose where to share project memories. This link keeps capture off. Review your memory before saving it.",
    ),
    submitLabel: msg("Link project"),
    fields: [
      choice(
        "shared",
        "Shared project",
        projects.map((project) => ({ value: project.sharedProjectId, label: project.name })),
        created,
      ),
    ],
    projectMemory: approval,
    command: (values) => ({
      _tag: "confirm-project-link",
      environmentId: checkout.environmentId,
      localProjectId: checkout.projectId,
      sharedProjectId: values.shared,
      expectedGeneration: checkout.generation,
    }),
  };
}

export function startProjectMemory(
  overview: AccountOverview,
  intent: RememberProjectMemory,
): Extract<Step, { kind: "form" }> | null {
  const env = overview.environments.find((e) => e.environmentId === intent.environmentId);
  if (env?.state !== "bound") return null;
  const link = checkoutLink(overview, intent);
  const checkout: Destination = {
    environmentId: intent.environmentId,
    projectId: intent.projectId,
    generation: link?.generation ?? null,
    bindingId: env.bindingId,
  };
  if (link?.state === "active") {
    return {
      kind: "form",
      form: projectLessonForm(overview, link.sharedProjectId, intent.statement, checkout),
      pages: [],
    };
  }
  const approval: LinkApproval = {
    kind: "link",
    accountId: overview.accountId,
    checkout,
    statement: intent.statement,
  };
  const create: PanelForm = {
    title: msg("Create a shared project"),
    description: msg(
      "After you create the project, confirm its link and review your memory. Capture stays off.",
    ),
    submitLabel: msg("Create project"),
    fields: [field("name", "Project name")],
    command: (values) => ({ _tag: "create-shared-project", name: values.name?.trim() }),
    projectMemory: approval,
  };
  return overview.sharedProjects.length === 0
    ? { kind: "form", form: create, pages: [] }
    : {
        kind: "form",
        form: linkMemoryForm(approval, overview.sharedProjects),
        pages: [formAction("Create a shared project", create)],
      };
}

export function matchesCheckout(
  overview: AccountOverview,
  approval: ProjectApproval,
  sharedProjectId: SharedProjectId | null,
): boolean {
  if (overview.accountId !== approval.accountId) return false;
  if (
    sharedProjectId !== null &&
    !overview.sharedProjects.some((project) => project.sharedProjectId === sharedProjectId)
  )
    return false;
  const checkout = approval.checkout;
  if (checkout === null) return true;
  const env = overview.environments.find((e) => e.environmentId === checkout.environmentId);
  if (env?.state !== "bound" || env.bindingId !== checkout.bindingId) return false;
  const link = checkoutLink(overview, checkout);
  if (approval.kind === "link")
    return link?.state !== "active" && (link?.generation ?? null) === checkout.generation;
  return (
    link?.state === "active" &&
    link.generation === checkout.generation &&
    link.sharedProjectId === sharedProjectId
  );
}
