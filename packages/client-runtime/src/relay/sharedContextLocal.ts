import { WS_METHODS, type EnvironmentId } from "@cocode/contracts";
import {
  ImportSelection,
  UserControlCommand,
  type AccountQuery,
  type AccountQueryResult,
  type ControlReceipt,
  type ImportGrant,
  type ProjectLink,
  type ProviderRootId,
  type SharedProjectId,
  type UnitRange,
} from "@cocode/contracts/sharedContext";
import type {
  SharedContextEnqueueImportResult,
  SharedContextPreviewEntry,
  SharedContextPreviewResult,
  SharedContextPreviewTextResult,
  SharedContextStatusResult,
} from "@cocode/contracts/sharedContextRpc";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "../state/runtime.ts";
import { receiptMessage, SharedContextFormError, type PanelContext } from "./sharedContextPanel.ts";

export function createCommands<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return {
    status: createEnvironmentRpcCommand(runtime, {
      label: "shared-context:local-status",
      tag: WS_METHODS.sharedContextStatus,
    }),
    preview: createEnvironmentRpcCommand(runtime, {
      label: "shared-context:preview-import",
      tag: WS_METHODS.sharedContextPreviewImport,
    }),
    text: createEnvironmentRpcCommand(runtime, {
      label: "shared-context:preview-text",
      tag: WS_METHODS.sharedContextPreviewText,
    }),
    enqueue: createEnvironmentRpcCommand(runtime, {
      label: "shared-context:enqueue-import",
      tag: WS_METHODS.sharedContextEnqueueImport,
    }),
    localDeletion: createEnvironmentRpcCommand(runtime, {
      label: "shared-context:local-deletion-effect",
      tag: WS_METHODS.sharedContextLocalDeletionEffect,
    }),
    removeHeld: createEnvironmentRpcCommand(runtime, {
      label: "shared-context:remove-held-data",
      tag: WS_METHODS.sharedContextRemoveHeldPartition,
    }),
  };
}

export type ImportPreview = Extract<SharedContextPreviewResult, { readonly kind: "preview" }>;
export interface ImportRangeSelection {
  readonly artifactKey: string;
  readonly ranges: ReadonlyArray<UnitRange>;
}

export function importTargets(
  context: PanelContext,
  links: ReadonlyArray<ProjectLink>,
  environmentId: EnvironmentId,
) {
  return context.projects.flatMap((project) => {
    const link = links.find(
      (candidate) =>
        candidate.state === "active" &&
        candidate.environmentId === environmentId &&
        project.environmentId === environmentId &&
        candidate.localProjectId === project.localProjectId,
    );
    return link === undefined ? [] : [{ ...project, sharedProjectId: link.sharedProjectId }];
  });
}

export function withStatus(
  context: PanelContext,
  environmentId: EnvironmentId,
  status: SharedContextStatusResult | null,
  accountId: string,
): PanelContext {
  if (status === null) return context;
  const projects = new Map(
    context.projects.map((project) => [
      encode([project.environmentId, project.localProjectId]),
      project,
    ]),
  );
  for (const project of status.localProjects) {
    const key = encode([environmentId, project.localProjectId]);
    projects.set(key, { ...projects.get(key), ...project, environmentId });
  }
  return {
    ...context,
    projects: [...projects.values()],
    offers:
      status.availability.kind === "active" && status.availability.accountId === accountId
        ? status.distillOffers
        : [],
  };
}
const decodeSelection = Schema.decodeUnknownResult(ImportSelection);
const decodeControl = Schema.decodeUnknownResult(UserControlCommand);
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export function importControl(input: {
  readonly accountId: string;
  readonly environmentId: EnvironmentId;
  readonly sharedProjectId: SharedProjectId;
  readonly rootId: ProviderRootId;
  readonly preview: ImportPreview;
  readonly selected: ReadonlyArray<ImportRangeSelection>;
}) {
  const failure = () =>
    Result.fail(
      new SharedContextFormError({
        message: "This import selection changed. Review a new preview.",
      }),
    );
  const firstEntry = input.preview.entries[0];
  if (
    firstEntry === undefined ||
    input.preview.entries.some(
      (entry) =>
        entry.accountId !== input.accountId ||
        entry.environmentId !== input.environmentId ||
        entry.sharedProjectId !== input.sharedProjectId ||
        entry.previewId !== input.preview.previewId ||
        entry.artifact.rootId !== input.rootId ||
        entry.bindingId !== firstEntry.bindingId ||
        entry.generation !== firstEntry.generation,
    )
  )
    return failure();
  if (
    input.preview.rootId !== input.rootId ||
    input.selected.length === 0 ||
    new Set(input.selected.map((item) => item.artifactKey)).size !== input.selected.length
  )
    return failure();
  const selections: ImportSelection[] = [];
  for (const selected of input.selected) {
    const entry = input.preview.entries.find(
      (item) => item.artifact.artifactKey === selected.artifactKey,
    );
    if (
      entry === undefined ||
      entry.accountId !== input.accountId ||
      entry.environmentId !== input.environmentId ||
      entry.sharedProjectId !== input.sharedProjectId ||
      entry.previewId !== input.preview.previewId ||
      entry.artifact.rootId !== input.rootId ||
      entry.sourceKind === "unsupported" ||
      selected.ranges.length === 0
    )
      return failure();
    const ranges = [...selected.ranges].sort(
      (left, right) => left.first - right.first || left.last - right.last,
    );
    for (const [index, range] of ranges.entries()) {
      const previous = ranges[index - 1];
      if (
        !entry.ranges.some(
          (available) => available.first <= range.first && available.last >= range.last,
        ) ||
        (previous !== undefined && previous.last >= range.first)
      )
        return failure();
    }
    const parsed = decodeSelection({
      artifactKey: entry.artifact.artifactKey,
      revision: entry.artifact.revision,
      ranges,
      fingerprint: entry.fingerprint,
      sourceKind: entry.sourceKind,
    });
    if (Result.isFailure(parsed)) return failure();
    selections.push(parsed.success);
  }
  return decodeControl({
    _tag: "authorize-import",
    environmentId: input.environmentId,
    previewId: input.preview.previewId,
    rootId: input.rootId,
    sharedProjectId: input.sharedProjectId,
    selections,
  }).pipe(
    Result.mapError(
      () =>
        new SharedContextFormError({
          message: "Check the selected ranges before approving this import.",
        }),
    ),
  );
}

const selectionIdentity = (selections: ReadonlyArray<ImportSelection>) =>
  encode(
    [...selections]
      .sort((left, right) =>
        left.artifactKey < right.artifactKey ? -1 : left.artifactKey > right.artifactKey ? 1 : 0,
      )
      .map((selection) => [
        selection.artifactKey,
        selection.revision,
        selection.fingerprint,
        selection.sourceKind,
        selection.ranges.map((range) => [range.first, range.last]),
      ]),
  );

export function matchingImportGrant(
  preview: ImportPreview,
  command: Extract<UserControlCommand, { readonly _tag: "authorize-import" }>,
  grants: ReadonlyArray<ImportGrant>,
): ImportGrant | null {
  const first = preview.entries[0];
  if (first === undefined) return null;
  return (
    grants.find(
      (grant) =>
        grant.previewId === preview.previewId &&
        grant.rootId === preview.rootId &&
        grant.environmentId === command.environmentId &&
        grant.bindingId === first.bindingId &&
        grant.sharedProjectId === command.sharedProjectId &&
        grant.generation === first.generation &&
        grant.grantedBy === first.accountId &&
        grant.state !== "revoked" &&
        selectionIdentity(grant.selections) === selectionIdentity(command.selections),
    ) ?? null
  );
}

export function checkedText(
  entry: SharedContextPreviewEntry,
  response: SharedContextPreviewTextResult,
  offset: number,
) {
  if (response.kind !== "text")
    return Result.fail(
      new SharedContextFormError({
        message: "This reviewed content is unavailable. Open a new preview.",
      }),
    );
  const through = response.offset + new TextEncoder().encode(response.maskedText).length;
  if (
    response.previewId !== entry.previewId ||
    response.artifactKey !== entry.artifact.artifactKey ||
    response.fingerprint !== entry.fingerprint ||
    response.offset !== offset ||
    response.maskedByteLength !== entry.maskedByteLength ||
    through > entry.maskedByteLength ||
    (through === offset && through < entry.maskedByteLength) ||
    response.nextOffset !== (through === entry.maskedByteLength ? null : through)
  )
    return Result.fail(
      new SharedContextFormError({
        message: "The reviewed text changed. Open a new preview before approving an import.",
      }),
    );
  return Result.succeed(response);
}

export function statusText(status: SharedContextStatusResult): string {
  switch (status.availability.kind) {
    case "signed-out":
      return "This environment is not linked to an account.";
    case "relink-required":
      return "Link this environment to your account again before sharing new work.";
    case "held":
      return "Local shared data is held. Relink this environment or clear the held local data.";
    case "active": {
      const modes = {
        "snapshot-needed": "Preparing account history",
        reconciling: "Checking current account settings",
        current: "In sync",
        "relay-unreachable": "Offline, changes waiting",
      };
      return `${modes[status.availability.mode]}. ${status.uploads.pending} uploads pending, ${status.uploads.rejected} rejected, ${status.uploads.held.reduce((sum, held) => sum + held.count, 0)} held.`;
    }
    default: {
      const unhandled: never = status.availability;
      return unhandled;
    }
  }
}

export interface ImportApprovalPorts {
  readonly isCurrent: () => boolean;
  readonly control: (
    command: UserControlCommand,
  ) => Promise<AtomCommandResult<ControlReceipt, unknown>>;
  readonly query: (query: AccountQuery) => Promise<AtomCommandResult<AccountQueryResult, unknown>>;
  readonly enqueue: (input: {
    readonly previewId: ImportPreview["previewId"];
    readonly importGrantId: ImportGrant["importGrantId"];
  }) => Promise<AtomCommandResult<SharedContextEnqueueImportResult, unknown>>;
}

export async function approveImport(
  input: Parameters<typeof importControl>[0],
  ports: ImportApprovalPorts,
): Promise<{ readonly queued: boolean; readonly message: string }> {
  const current = () => ports.isCurrent();
  const stale = { queued: false, message: "Your account changed. Open the import preview again." };
  if (!current()) return stale;
  const command = importControl(input);
  if (Result.isFailure(command)) return { queued: false, message: command.failure.message };
  const receipt = await ports.control(command.success);
  if (!current()) return stale;
  if (receipt._tag === "Failure") return { queued: false, message: requestFailure(receipt) };
  if (receipt.value.outcome._tag === "rejected")
    return { queued: false, message: receiptMessage(receipt.value) };
  if (command.success._tag !== "authorize-import")
    return { queued: false, message: "This import selection is unavailable." };
  const grants = await ports.query({
    _tag: "import-grants",
    environmentId: input.environmentId,
    previewId: input.preview.previewId,
    after: null,
    limit: 100,
  });
  if (!current()) return stale;
  if (grants._tag === "Failure") return { queued: false, message: requestFailure(grants) };
  const grant =
    grants.value._tag === "import-grants"
      ? matchingImportGrant(input.preview, command.success, grants.value.grants)
      : null;
  if (grant === null)
    return {
      queued: false,
      message: "Approval saved, but the matching import is unavailable. Refresh and try again.",
    };
  if (grant.state === "uploaded")
    return {
      queued: false,
      message: "This approval was already processed. Open a new preview to import again.",
    };
  const result = await ports.enqueue({
    previewId: input.preview.previewId,
    importGrantId: grant.importGrantId,
  });
  if (!current()) return stale;
  if (result._tag === "Failure") return { queued: false, message: requestFailure(result) };
  switch (result.value.kind) {
    case "queued":
      return { queued: true, message: `${result.value.units} source units queued for upload.` };
    case "new-preview-required":
      return {
        queued: false,
        message: "This preview is no longer available. Review a new preview before importing.",
      };
    case "unavailable":
      return {
        queued: false,
        message: "The import was not queued. Try again when the environment and account are ready.",
      };
    default: {
      const unhandled: never = result.value;
      return unhandled;
    }
  }
}

function requestFailure(result: {
  readonly _tag: "Failure";
  readonly cause: import("effect/Cause").Cause<unknown>;
}): string {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error ? error.message : "The import request could not finish. Try again.";
}
