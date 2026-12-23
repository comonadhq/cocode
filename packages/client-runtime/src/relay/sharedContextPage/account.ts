import { PROVIDER_DISPLAY_NAMES } from "@cocode/contracts/model";
import type {
  AccountQuery,
  ControlRequest,
  DeletionScope,
  DeletionState,
  UsageView,
  UserControlCommand,
} from "@cocode/contracts/sharedContext";
import { mSource, msg } from "gt-i18n";
import { projectLessonForm } from "./records.ts";
import { capacityForm, control, topicLabel } from "../sharedContextPanel.ts";
import {
  DEFAULT_SHARED_CONTEXT_LIMIT_BYTES,
  type SharedContextAccountData,
} from "../sharedContextState.ts";
import type {
  Attention,
  Coverage,
  History,
  LiveAction,
  PageContext,
  Projects,
  RequestRow,
  RowAction,
  Status,
  Summary,
  UsageAmount,
  UsageTone,
} from "./model.ts";
import {
  CAPTURE_UPLOADS,
  LIMIT_PROMISE,
  SECTION_TITLES,
  formAction,
  formatBytes,
  importBlocker,
  moveLinkText,
  named,
  plural,
  shorten,
  type Names,
} from "./shared.ts";

const SHARED_CONTEXT_MEANING =
  "Shared context keeps selected memories and plans in a private account archive. Capture, imports and day dream each need their own approval.";
const CAPTURE_MEANING = `${CAPTURE_UPLOADS} Pausing keeps existing history.`;
const CONTROL_TITLES = {
  "enable-shared-context": "Turn on shared context",
  "set-storage-limit": "Change archive limit",
  "create-shared-project": "Create shared project",
  "confirm-project-link": "Link project",
  "set-work-scope": "Choose topic",
  "unlink-project": "Unlink project",
  "set-capture": "Change capture",
  "correct-memory": "Add memory",
  "forget-memory": "Forget memory",
  "reverse-suppression": "Undo forgetting",
  "resolve-review": "Resolve suggestion",
  "decide-proposal": "Decide plan proposal",
  "delete-scope": "Delete shared history",
  "set-routine": "Change day dream",
  "request-run-now": "Run day dream",
  "set-exposure": "Change context sharing",
  "set-provider-root": "Change import folder",
  "authorize-import": "Approve import selection",
  "decide-control-request": "Decide requested change",
} satisfies Record<UserControlCommand["_tag"], string>;

type DirectCommand = Exclude<
  UserControlCommand,
  {
    readonly _tag:
      | "delete-scope"
      | "forget-memory"
      | "decide-proposal"
      | "resolve-review"
      | "authorize-import"
      | "decide-control-request";
  }
>;

const USAGE_TONES = {
  ok: "neutral",
  "near-limit": "warning",
  "uploads-paused": "error",
} satisfies Record<UsageView["state"], UsageTone>;

function usageAmount(usage: UsageView): UsageAmount {
  const used = usage.storedBytes;
  const tone = USAGE_TONES[usage.state];
  return usage.limitBytes === null
    ? {
        kind: "no-limit",
        text: mSource(msg`${{ used: formatBytes(used) }} used. No archive limit is set.`),
        tone,
      }
    : {
        kind: "limited",
        text: mSource(
          msg`${{ used: formatBytes(used) }} of ${{ limit: formatBytes(usage.limitBytes) }} used`,
        ),
        usedBytes: used,
        limitBytes: usage.limitBytes,
        tone,
      };
}

export function buildSummary(data: SharedContextAccountData, projects: Projects): Summary {
  const overview = data.overview;
  const paused = overview.controls.capturePaused;
  const active = overview.links.filter((link) => link.state === "active");
  const enabled = active.filter((link) => link.captureEnabled);
  const capturing = enabled.filter(
    (link) =>
      overview.environments.find((binding) => binding.environmentId === link.environmentId)
        ?.state === "bound",
  ).length;
  const limit = overview.usage.limitBytes;
  const changeLimit = formAction(
    "Change limit",
    capacityForm(limit ?? DEFAULT_SHARED_CONTEXT_LIMIT_BYTES, true),
  );
  const full = overview.usage.state === "uploads-paused";
  const coverage: Coverage =
    overview.sharedProjects.length === 0
      ? {
          kind: "no-projects",
          label: msg("Nothing is captured yet"),
          tone: "info",
          detail: msg(
            "Create a shared project, then link a project on an environment. Capture starts only for linked projects.",
          ),
          next: projects.create,
        }
      : active.length === 0
        ? {
            kind: "no-links",
            label: msg("No linked checkouts"),
            tone: "info",
            detail: msg(
              "Link a project on an environment to a shared project. Capture starts only for linked projects.",
            ),
            next: projects.link,
          }
        : paused
          ? {
              kind: "paused",
              label: msg("Capture paused"),
              tone: "warning",
              detail: msg("Capture is paused for the whole account. Existing history stays."),
              next: null,
            }
          : enabled.length === 0
            ? {
                kind: "capture-off",
                label: msg("Capture is off for every linked checkout"),
                tone: "neutral",
                detail: msg("Turn on capture for a checkout under Shared projects."),
                next: null,
              }
            : capturing === 0
              ? {
                  kind: "needs-relink",
                  label: msg("Linked environments need a relink"),
                  tone: "warning",
                  detail: msg(
                    "Capture is on, but no environment with a capturing checkout can share new work. See Environments.",
                  ),
                  next: null,
                }
              : {
                  kind: "capturing",
                  label: mSource(
                    msg`Capturing ${{ count: plural(capturing, "linked checkout", "linked checkouts") }}`,
                  ),
                  tone: full ? "warning" : "success",
                  detail: full
                    ? msg(
                        "The archive is at its limit. New work waits on your environments until you raise the limit or delete history.",
                      )
                    : msg("New work from these checkouts goes to your private archive."),
                  next: full ? changeLimit : null,
                };
  const usageStatus = {
    ok: limit === null ? null : { label: msg("Below the limit"), tone: "success" },
    "near-limit": limit === null ? null : { label: msg("Near the limit"), tone: "warning" },
    "uploads-paused": {
      label: limit === null ? msg("Uploads paused") : msg("Uploads paused at the limit"),
      tone: "error",
    },
  } satisfies Record<UsageView["state"], Status | null>;
  return {
    title: SECTION_TITLES.summary,
    meaning: SHARED_CONTEXT_MEANING,
    coverage,
    capture: {
      title: msg("Capture for the whole account"),
      checked: !paused,
      name: "Capture for the whole account",
      intent: control(paused ? "Resume capture" : "Pause capture", {
        _tag: "set-capture",
        target: { _tag: "account" },
        enabled: paused,
      }),
      meaning: CAPTURE_MEANING,
      status: paused
        ? { label: msg("Paused"), tone: "warning" }
        : { label: msg("Allowed"), tone: "success" },
    },
    usage: {
      title: `${formatBytes(overview.usage.storedBytes)} stored`,
      name: "Archive usage",
      detail:
        limit === null
          ? msg("History stays until you delete it.")
          : mSource(
              msg`${{ limit: formatBytes(limit) }} archive limit. ${{ promise: LIMIT_PROMISE }}`,
            ),
      status: usageStatus[overview.usage.state],
      amount: usageAmount(overview.usage),
    },
    changeLimit,
  };
}

export function buildAttention(
  data: SharedContextAccountData,
  context: PageContext,
  names: Names,
): Attention {
  const requests = data.overview.pendingRequests
    .filter((request) => request.state === "pending")
    .map((request) => requestRow(request, data, context, names));
  const proposals = data.overview.planProposals ?? 0;
  const waiting = [
    data.overview.reviewItems === 0
      ? null
      : plural(data.overview.reviewItems, "suggestion", "suggestions"),
    proposals === 0 ? null : plural(proposals, "plan proposal", "plan proposals"),
  ].filter((part) => part !== null);
  const review: Attention["review"] =
    waiting.length === 0
      ? null
      : {
          label: mSource(msg`${{ items: waiting.join(" and ") }} to review`),
          action: "Review",
          filter: "review",
        };
  return {
    title: SECTION_TITLES.attention,
    requests,
    review,
    empty:
      requests.length === 0 && review === null
        ? "No requests from agents or day dream. You decide each request."
        : null,
  };
}

function requestRow(
  request: ControlRequest,
  data: SharedContextAccountData,
  context: PageContext,
  names: Names,
): RequestRow {
  const command = request.command;
  const title =
    command._tag === "correct-memory" && command.supersedes !== null
      ? "Replace memory"
      : CONTROL_TITLES[command._tag];
  const environment = names.environment(request.environmentId);
  const proposer = request.proposer;
  const row = (
    subject: string,
    description: string,
    review: LiveAction | null,
    approve: RowAction | null,
  ): RequestRow => ({
    key: request.requestId,
    title,
    proposer:
      proposer._tag === "routine"
        ? `Requested by day dream on ${environment}`
        : `Requested by ${PROVIDER_DISPLAY_NAMES[proposer.driver] ?? proposer.driver} in ${names.destination({ _tag: "thread", environmentId: request.environmentId, threadId: proposer.threadId })}`,
    description,
    review,
    approve,
    reject: named(
      `Reject: ${title} · ${subject}`,
      control("Reject", {
        _tag: "decide-control-request",
        requestId: request.requestId,
        decision: "reject",
      }),
    ),
  });
  const review = (change: string, check: string, query: AccountQuery): RequestRow =>
    row(
      change,
      `${change}. ${check}`,
      {
        ...named(`Review: ${title} · ${change}`, {
          kind: "query",
          label: msg("Review"),
          query,
          request: { ...request, change },
        }),
        blocked: null,
      },
      null,
    );
  const direct = (change: DirectCommand): RequestRow => {
    const description = describeCommand(change, data, names);
    return row(
      description,
      description,
      null,
      named(
        `Approve: ${title} · ${description}`,
        control(
          "Approve",
          { _tag: "decide-control-request", requestId: request.requestId, decision: "accept" },
          description,
        ),
      ),
    );
  };
  switch (command._tag) {
    case "delete-scope":
      return review(
        `Delete shared history: ${deletionScope(command.scope, names)}`,
        "Review the current deletion scope and affected records before you approve.",
        { _tag: "deletion-preview", scope: command.scope },
      );
    case "forget-memory":
      return review(
        "Forget a memory",
        "Review the memory and what else it affects before you approve.",
        { _tag: "forget-preview", record: command.record },
      );
    case "decide-proposal":
      return review(
        `${command.decision === "accept" ? "Accept" : "Reject"} the plan proposal for ${names.project(command.sharedProjectId)}`,
        "Review the current proposal before you approve.",
        { _tag: "record", recordId: command.proposal.recordId },
      );
    case "resolve-review":
      return review(
        {
          "accept-candidate": "Accept the suggestion",
          "keep-current": "Keep the current memory",
          dismiss: "Dismiss the suggestion",
        }[command.resolution],
        "Review the current suggestion before you approve.",
        { _tag: "record", recordId: command.reviewItem.recordId },
      );
    case "authorize-import": {
      const roots = data.overview.controls.providerRoots;
      const folder = roots.find((item) => item.rootId === command.rootId)?.originLabel;
      const subject = `Import from ${folder ?? "an unknown folder"} into ${names.project(command.sharedProjectId)}`;
      const root = roots.find((item) => item.rootId === command.rootId && item.state === "active");
      return root === undefined
        ? row(subject, "This folder is no longer approved. Reject this request.", null, null)
        : row(
            subject,
            "Review files opens your own import from this folder. After you import, reject this request.",
            {
              ...named(`Review files: ${title} · ${subject}`, {
                kind: "scan",
                label: msg("Review files"),
                root,
              }),
              blocked: importBlocker(context.environments, data.overview.links, root.environmentId),
            },
            null,
          );
    }
    case "correct-memory":
      if (command.supersedes !== null)
        return review(
          `Replace a memory for ${names.scope(command.scope)} with “${command.statement}”`,
          "Review the memory it replaces before you approve.",
          { _tag: "record", recordId: command.supersedes.recordId },
        );
      if (command.scope._tag === "project" && request.proposer._tag === "thread-agent") {
        const review = projectLessonForm(
          data.overview,
          command.scope.sharedProjectId,
          command.statement,
          null,
          request.requestId,
        );
        const description = describeCommand(command, data, names);
        return row(
          description,
          `Pending · ${description}`,
          {
            ...named(
              `Review pending memory for ${names.project(command.scope.sharedProjectId)}`,
              formAction("Review and edit", review),
            ),
            blocked: null,
          },
          null,
        );
      }
      return direct(command);
    case "decide-control-request":
      return row(
        "Decide another request",
        "This request asks to decide another request. Decide that request yourself.",
        null,
        null,
      );
    case "enable-shared-context":
    case "set-storage-limit":
    case "create-shared-project":
    case "confirm-project-link":
    case "set-work-scope":
    case "unlink-project":
    case "set-capture":
    case "reverse-suppression":
    case "set-routine":
    case "request-run-now":
    case "set-exposure":
    case "set-provider-root":
      return direct(command);
    default: {
      const unhandled: never = command;
      return unhandled;
    }
  }
}

function describeCommand(
  command: DirectCommand,
  data: SharedContextAccountData,
  names: Names,
): string {
  switch (command._tag) {
    case "enable-shared-context":
      return mSource(
        msg`Turn on a private account archive with a ${{ limit: formatBytes(command.limitBytes) }} limit.`,
      );
    case "set-storage-limit":
      return mSource(
        msg`Set the archive limit to ${{ limit: formatBytes(command.limitBytes) }}. Existing history stays.`,
      );
    case "create-shared-project":
      return mSource(
        msg`Create the shared project “${{ name: command.name }}”. It stays until Delete project history removes it and unlinks its checkouts.`,
      );
    case "confirm-project-link": {
      const place = `${names.checkout(command.environmentId, command.localProjectId)} on ${names.environment(command.environmentId)}`;
      const current = data.overview.links.find(
        (link) =>
          link.state === "active" &&
          link.environmentId === command.environmentId &&
          link.localProjectId === command.localProjectId,
      );
      return current === undefined || current.sharedProjectId === command.sharedProjectId
        ? mSource(msg`Link ${{ place }} to ${{ project: names.project(command.sharedProjectId) }}.`)
        : moveLinkText(
            place,
            names.project(current.sharedProjectId),
            names.project(command.sharedProjectId),
          );
    }
    case "set-work-scope": {
      const checkout = `${names.checkout(command.environmentId, command.localProjectId)} on ${names.environment(command.environmentId)}`;
      if (command.workScopeId === null)
        return mSource(
          msg`Clear the topic for ${{ checkout }}. Automatic matching by branch returns.`,
        );
      return mSource(
        msg`Choose the topic ${{ topic: topicLabel(data, command.workScopeId) ?? msg("that the agent picked") }} for ${{ checkout }}.`,
      );
    }
    case "unlink-project":
      return mSource(
        msg`Unlink ${{ checkout: names.checkout(command.environmentId, command.localProjectId) }} on ${{ environment: names.environment(command.environmentId) }}. New capture and brief delivery stop. Retained history stays until you delete it.`,
      );
    case "set-capture":
      return `${command.enabled ? "Resume" : "Pause"} capture for ${command.target._tag === "account" ? "the whole account" : `${names.checkout(command.target.environmentId, command.target.localProjectId)} on ${names.environment(command.target.environmentId)}`}.${command.enabled ? ` ${CAPTURE_UPLOADS}` : ""}`;
    case "correct-memory":
      return mSource(
        msg`Save this memory for ${{ scope: names.scope(command.scope) }}: ${{ statement: command.statement }}`,
      );
    case "reverse-suppression":
      return msg(
        "Stop excluding this memory and its known evidence. Deleted history stays deleted.",
      );
    case "set-routine":
      return command.enabled
        ? mSource(
            msg`Turn on day dream at ${{ localTime: command.schedule.localTime }} · ${{ timeZone: command.schedule.timeZone }}. Each environment runs it with its default text generation model.`,
          )
        : mSource(
            msg`Turn off day dream. Its schedule stays ${{ localTime: command.schedule.localTime }} · ${{ timeZone: command.schedule.timeZone }}.`,
          );
    case "request-run-now":
      return msg("Run day dream now. If a run is already open, this request joins it.");
    case "set-exposure":
      return command.enabled
        ? mSource(
            msg`Turn sharing on for ${{ destination: names.destination(command.target) }}. It receives eligible shared context while its project is linked.`,
          )
        : mSource(msg`Turn sharing off for ${{ destination: names.destination(command.target) }}.`);
    case "set-provider-root":
      return command.enabled
        ? mSource(
            msg`Approve the folder “${{ label: command.originLabel }}” on ${{ environment: names.environment(command.environmentId) }}: ${{ path: command.canonicalPath }}. CoCode scans only the folder you approve.`,
          )
        : mSource(
            msg`Revoke the folder “${{ label: command.originLabel }}” on ${{ environment: names.environment(command.environmentId) }}: ${{ path: command.canonicalPath }}.`,
          );
    default: {
      const unhandled: never = command;
      return unhandled;
    }
  }
}

function deletionScope(scope: DeletionScope, names: Names): string {
  switch (scope._tag) {
    case "account-archive":
      return msg("Account archive");
    case "shared-project":
      return names.project(scope.sharedProjectId);
    case "record":
      return msg("One shared record");
    case "thread-history":
      return mSource(
        msg`Thread history of ${{ destination: names.destination({ _tag: "thread", environmentId: scope.environmentId, threadId: scope.threadId }) }}`,
      );
    case "source-units":
      return plural(scope.sourceUnitIds.length, "captured item", "captured items");
    default: {
      const unhandled: never = scope;
      return unhandled;
    }
  }
}

export function buildHistory(data: SharedContextAccountData, names: Names): History {
  const overview = data.overview;
  const deletionStatus = {
    accepted: { label: msg("Deletion accepted"), tone: "info" },
    "active-store-removed": { label: msg("Deleted"), tone: "success" },
    "cleanup-pending": { label: msg("Removed, cleanup pending"), tone: "warning" },
    purged: { label: msg("Cleanup complete"), tone: "success" },
  } satisfies Record<DeletionState, Status>;
  const excluded = overview.excludedThreads ?? [];
  const canToggleThreadCapture = overview.capabilities?.threadCaptureExclusion === true;
  const forgotten = overview.suppressions.filter((item) => item.state === "active").length;
  const inProgress = overview.deletions.filter(
    (item) => item.state === "accepted" || item.state === "cleanup-pending",
  ).length;
  const omitted = overview.omitted?.deletions ?? 0;
  const parts = [
    excluded.length === 0
      ? null
      : plural(excluded.length, "thread with capture off", "threads with capture off"),
    forgotten === 0 ? null : plural(forgotten, "forgotten memory", "forgotten memories"),
    inProgress === 0 ? null : `${plural(inProgress, "deletion", "deletions")} in progress`,
  ].filter((part) => part !== null);
  return {
    title: SECTION_TITLES.history,
    summary: parts.length === 0 ? msg("Nothing forgotten or being deleted") : parts.join(" · "),
    excludedThreads: [...excluded]
      .sort((left, right) => right.excludedAt - left.excludedAt)
      .map((exclusion) => {
        const title = names.title({
          _tag: "thread",
          environmentId: exclusion.environmentId,
          threadId: exclusion.threadId,
        });
        const environmentName = names.environment(exclusion.environmentId);
        const threadSuffix =
          exclusion.threadId.length > 24
            ? `${exclusion.threadId.slice(0, 23)}…`
            : exclusion.threadId;
        return {
          key: `${exclusion.environmentId}:${exclusion.threadId}`,
          title,
          detail: mSource(
            msg`${{ environment: environmentName }} · ${{ thread: threadSuffix }} · Capture is off for this thread. Turning capture back on frees this exclusion slot.`,
          ),
          status: { label: msg("Capture off"), tone: "warning" },
          enable: canToggleThreadCapture
            ? named(
                `Turn capture on: ${title} · ${environmentName}`,
                control(
                  "Turn capture on",
                  {
                    _tag: "set-thread-capture",
                    environmentId: exclusion.environmentId,
                    threadId: exclusion.threadId,
                    enabled: true,
                  },
                  "Turn capture back on for this thread and free its exclusion slot? Earlier turns captured while excluded stay blocked.",
                ),
              )
            : null,
        };
      }),
    suppressions: overview.suppressions.map((suppression) => {
      const memory = data.records.find(
        (record) => record.recordId === suppression.record.recordId,
      )?.body;
      const title = memory?._tag === "memory" ? shorten(memory.claim) : "Forgotten memory";
      const active = suppression.state === "active";
      return {
        key: suppression.suppressionId,
        title,
        detail: active
          ? suppression.units.length === 0
            ? msg("It is not used in briefs or day dream.")
            : mSource(
                msg`It and ${{ evidence: plural(suppression.units.length, "evidence item", "evidence items") }} are not used in briefs or day dream.`,
              )
          : msg("Back in automatic use."),
        state: suppression.state,
        status: active
          ? { label: msg("Excluded from automatic use"), tone: "warning" }
          : { label: msg("Forgetting undone"), tone: "neutral" },
        view: named(`View: ${title}`, {
          kind: "query",
          label: msg("View"),
          query: { _tag: "record", recordId: suppression.record.recordId },
        }),
        undo: active
          ? named(
              `Undo: ${title}`,
              control(
                "Undo",
                {
                  _tag: "reverse-suppression",
                  suppressionId: suppression.suppressionId,
                  expectedChangedAt: suppression.changedAt,
                },
                "Stop excluding this memory and its known evidence from automatic use? Deleted history stays deleted.",
              ),
            )
          : null,
      };
    }),
    deletions: [...overview.deletions]
      .sort((left, right) => right.changedAt - left.changedAt)
      .map((deletion) => ({
        key: deletion.deletionId,
        scope: deletion.label ?? deletionScope(deletion.scope, names),
        state: deletion.state,
        status: deletionStatus[deletion.state],
      })),
    moreDeletions:
      omitted === 0
        ? null
        : `${plural(omitted, "older deletion is", "older deletions are")} not shown.`,
    deleteArchive: {
      kind: "delete",
      label: msg("Delete account archive"),
      scope: { _tag: "account-archive" },
    },
    deleteArchiveDetail:
      "Removes all shared history from your account after a preview. Capture, project links and sharing stay as they are, so new work uploads again. Pause capture and unlink projects to stop it. Local provider history on your environments stays.",
  };
}
