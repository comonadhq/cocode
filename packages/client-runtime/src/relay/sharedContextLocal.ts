import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { WS_METHODS } from "@cocode/contracts/rpc";
import {
  ImportSelection,
  UserControlCommand,
  type AccountQuery,
  type AccountQueryResult,
  type ContentDigest,
  type ControlReceipt,
  type DirectAccountControlCommand,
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
  SharedContextUnavailableReason,
} from "@cocode/contracts/sharedContextRpc";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Atom from "effect/reactivity/Atom";
import { mSource, msg, part, plural } from "gt-i18n";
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

export const UNAVAILABLE_REASONS = {
  "relay-unreachable":
    "CoCode Connect cannot be reached from this environment. Try again when it is online.",
  "connection-changed":
    "The CoCode Connect link of this environment changed. Open the review again.",
  "binding-mismatch": "The CoCode Connect link of this environment changed. Open the review again.",
  "authority-revoked":
    "This environment no longer shares with your account. Link it again in CoCode Connect.",
  "relink-required": "This environment needs a new link. Link it again in CoCode Connect.",
  "not-enabled": "Shared context is not turned on for this account.",
  "recovery-hold":
    "Sharing is paused while CoCode Connect checks your account data. Try again later.",
  "protocol-error": "CoCode Connect sent an answer this environment cannot read. Try again.",
  "snapshot-changed": "Account data changed during the request. Try again.",
  policy: "Account settings changed. Try again after this environment syncs.",
  capacity:
    "The review is too large to send, or the account archive is full. Choose a smaller folder or raise the archive limit.",
  integrity: "The reviewed data did not match. Try again.",
  "root-revoked": "This folder is no longer approved. Approve the folder again.",
  "root-not-granted": "This folder is no longer approved. Approve the folder again.",
  "root-unavailable": "This folder cannot be read on this environment. Check that it exists.",
  "root-changed": "The folder changed during the review. Build the preview again.",
  "invalid-continuation": "This review page expired. Build the preview again.",
  "capability-unavailable": "This environment cannot scan folders safely. Update CoCode on it.",
  "scan-capacity": "The folder is too large to review. Choose a smaller folder.",
  "invalid-limits": "The review limits are not valid. Update CoCode on this environment.",
  "randomness-unavailable": "This environment could not start the review. Try again.",
  "not-linked": "Link a project in this environment before importing.",
  "partition-held": "This environment holds local shared data. Check the environment first.",
  "no-cache":
    "This environment has not synced with your account yet. Try again after its first sync.",
  "grant-not-authorized": "This import approval is no longer current. Open the review again.",
  "new-preview-required": "This preview is no longer available. Build a new preview.",
  "invalid-text-range": "This part of the reviewed text is not available. Open the file again.",
} satisfies Record<SharedContextUnavailableReason, string>;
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

export interface ImportApprovalPorts {
  readonly isCurrent: () => boolean;
  readonly control: (
    command: DirectAccountControlCommand,
    options?: { readonly reviewedPreviewDigest?: ContentDigest },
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
  const stale = {
    queued: false,
    message: msg("Your account changed. Open the import preview again."),
  };
  if (!current()) return stale;
  const command = importControl(input);
  if (Result.isFailure(command)) return { queued: false, message: command.failure.message };
  const receipt = await ports.control(command.success);
  if (!current()) return stale;
  if (receipt._tag === "Failure") return { queued: false, message: requestFailure(receipt) };
  if (receipt.value.outcome._tag === "rejected")
    return { queued: false, message: receiptMessage(receipt.value) };
  if (command.success._tag !== "authorize-import")
    return { queued: false, message: msg("This import selection is unavailable.") };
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
      message: msg(
        "Approval saved, but the matching import is unavailable. Refresh and try again.",
      ),
    };
  if (grant.state === "uploaded")
    return {
      queued: false,
      message: msg("This approval was already processed. Open a new preview to import again."),
    };
  const result = await ports.enqueue({
    previewId: input.preview.previewId,
    importGrantId: grant.importGrantId,
  });
  if (!current()) return stale;
  if (result._tag === "Failure") return { queued: false, message: requestFailure(result) };
  return enqueueOutcome(result.value);
}

export function enqueueOutcome(result: SharedContextEnqueueImportResult): {
  readonly queued: boolean;
  readonly message: string;
} {
  switch (result.kind) {
    case "queued":
      return {
        queued: true,
        message: mSource(
          msg`${plural(
            { count: result.units },
            {
              one: part`${{ count: result.units }} item`,
              other: part`${{ count: result.units }} items`,
            },
          )} queued for upload.`,
        ),
      };
    case "new-preview-required":
      return {
        queued: false,
        message: msg("This preview is no longer available. Review a new preview before importing."),
      };
    case "unavailable":
      return {
        queued: false,
        message: mSource(
          msg`The import was not queued. ${{ reason: UNAVAILABLE_REASONS[result.reason] }}`,
        ),
      };
    default: {
      const unhandled: never = result;
      return unhandled;
    }
  }
}

function requestFailure(result: {
  readonly _tag: "Failure";
  readonly cause: import("effect/Cause").Cause<unknown>;
}): string {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error
    ? error.message
    : msg("The import request could not finish. Try again.");
}
