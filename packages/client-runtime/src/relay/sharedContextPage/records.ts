import type {
  AccountOverview,
  ControlRequestId,
  RecordId,
  RecordRef,
  RecordScope,
  ReviewReason,
  SharedProjectId,
  SharedRecord,
  SharedRecordKind,
  Suppression,
  UserControlCommand,
} from "@cocode/contracts/sharedContext";
import { mSource, msg } from "gt-i18n";
import {
  choice,
  control,
  field,
  progressText,
  type PanelAction,
  type PanelForm,
} from "../sharedContextPanel.ts";
import type { Destination } from "./projectMemory.ts";
import type { ListState, SharedContextAccountData } from "../sharedContextState.ts";
import {
  RECORD_FILTERS,
  type CurrentMemory,
  type RecordFilter,
  type RecordRow,
  type Records,
  type Tone,
} from "./model.ts";
import {
  LABELS,
  SECTION_TITLES,
  formAction,
  listView,
  named,
  paging,
  plural,
  shorten,
  type Names,
} from "./shared.ts";

const RECORD_EMPTY = {
  review:
    "Nothing to review. Uncertain, imported and disputed memories and plan changes from day dream and imports wait here.",
  memories:
    "No memories yet. Memories appear after day dream reviews captured work, after an import, or when you add one.",
  plans: "No plans yet. A plan appears after you accept a plan proposal.",
  all: "No shared records yet.",
} satisfies Record<RecordFilter, string>;

const REVIEW_REASONS = {
  "uncertain-conflict": "Uncertain or in conflict with a memory",
  "correction-dispute": "Disputes your memory",
  "unknown-origin": "Source unknown",
  "external-authorship": "Not from your messages or repository files",
  "uncertain-scope": "Scope unclear",
  "imported-claim": "From an import",
} satisfies Record<ReviewReason, string>;

const isRecordFilter = (value: string): value is RecordFilter =>
  Object.hasOwn(RECORD_FILTERS, value);
const FILTER_KEYS = Object.keys(RECORD_FILTERS).filter(isRecordFilter);

export function loadedFilter(kinds: ReadonlyArray<SharedRecordKind>): RecordFilter {
  const match = FILTER_KEYS.find((filter) => {
    const expected: ReadonlyArray<SharedRecordKind> = RECORD_FILTERS[filter].kinds;
    return (
      expected.length === kinds.length && expected.every((kind, index) => kinds[index] === kind)
    );
  });
  return match ?? "all";
}

const ref = (record: SharedRecord): RecordRef => ({
  recordId: record.recordId,
  revision: record.revision,
});

export function projectLessonForm(
  overview: Pick<AccountOverview, "accountId" | "sharedProjects">,
  sharedProjectId: SharedProjectId,
  statement: string,
  checkout: Destination | null,
  requestId?: ControlRequestId,
): PanelForm {
  const name =
    overview.sharedProjects.find((p) => p.sharedProjectId === sharedProjectId)?.name ??
    sharedProjectId;
  const disclosure = mSource(
    msg`Linked environments can send this memory to agents in “${{ name }}” across topics. Saving shares only this text and leaves capture unchanged. Deleting the chat keeps the memory. Older servers may send it without checking relevance.`,
  );
  return {
    fields: [field("statement", "Memory", statement, "multiline")],
    key: "project-memory",
    command: (values) => ({
      _tag: "correct-memory",
      scope: { _tag: "project", sharedProjectId },
      statement: values.statement?.trim(),
      supersedes: null,
    }),
    title:
      requestId !== undefined
        ? msg("Review pending project memory")
        : statement === ""
          ? msg("Add a project memory")
          : msg("Remember for this project"),
    description:
      requestId === undefined
        ? disclosure
        : `${disclosure} ${msg("Editing rejects the original proposal before saving your version.")}`,
    submitLabel: requestId === undefined ? msg("Save memory") : msg("Approve memory"),
    projectMemory: {
      kind: "save",
      accountId: overview.accountId,
      checkout,
      request: requestId === undefined ? null : { requestId, statement },
    },
  };
}

type MemoryTarget =
  | { readonly kind: "new" }
  | { readonly kind: "project"; readonly sharedProjectId: SharedProjectId }
  | {
      readonly kind: "replace";
      readonly scope: RecordScope;
      readonly statement: string;
      readonly supersedes: RecordRef;
    };

export function memoryForm(target: MemoryTarget, data: SharedContextAccountData): PanelForm {
  const base = {
    description: msg(
      "Your memory takes priority over generated suggestions in its scope. Older servers may send project memories without checking relevance.",
    ),
    submitLabel: msg("Save memory"),
  };
  switch (target.kind) {
    case "new": {
      const projects = data.overview.sharedProjects;
      return {
        ...base,
        title: msg("Add a memory"),
        fields: [
          field("statement", "Memory", "", "multiline"),
          choice(
            "scope",
            "Applies to",
            [
              { value: "personal", label: msg("Personal") },
              ...projects.map((project) => ({
                value: `project:${project.sharedProjectId}`,
                label: project.name,
              })),
            ],
            "personal",
          ),
        ],
        command: (values) => ({
          _tag: "correct-memory",
          scope:
            values.scope === "personal"
              ? { _tag: "personal" }
              : {
                  _tag: "project",
                  sharedProjectId: projects.find(
                    (project) => `project:${project.sharedProjectId}` === values.scope,
                  )?.sharedProjectId,
                },
          statement: values.statement,
          supersedes: null,
        }),
      };
    }
    case "project":
      return projectLessonForm(data.overview, target.sharedProjectId, "", null);
    case "replace":
      return {
        ...base,
        title: msg("Correct this memory"),
        fields: [field("statement", "Memory", target.statement, "multiline")],
        command: (values) => ({
          _tag: "correct-memory",
          scope: target.scope,
          statement: values.statement,
          supersedes: target.supersedes,
        }),
      };
    default: {
      const unhandled: never = target;
      return unhandled;
    }
  }
}

export function buildRecords(
  data: SharedContextAccountData,
  filter: RecordFilter,
  after: RecordId | null,
  state: ListState,
  names: Names,
): Records {
  const kinds: ReadonlyArray<SharedRecordKind> = RECORD_FILTERS[filter].kinds;
  const waiting = data.overview.reviewItems + (data.overview.planProposals ?? 0);
  const rows = data.records
    .filter((record) => kinds.includes(record.body._tag))
    .map((record) => recordRow(record, data, names));
  const list = listView(state, "memories and plans");
  const loaded = list.kind === "loaded";
  return {
    title: SECTION_TITLES.records,
    filterName: `${SECTION_TITLES.records} filter`,
    filter,
    filters: FILTER_KEYS.map((value) => ({
      value,
      label: RECORD_FILTERS[value].label,
      count: value === "review" && waiting > 0 ? waiting : null,
    })),
    list,
    rows,
    empty:
      rows.length > 0 || !loaded
        ? null
        : after === null
          ? RECORD_EMPTY[filter]
          : "No records on this page.",
    addMemory: formAction("Add memory", memoryForm({ kind: "new" }, data)),
    paging: loaded ? paging("memories and plans", after, data.nextRecords) : null,
  };
}

function currentMemory(recordId: RecordId, data: SharedContextAccountData): CurrentMemory | null {
  const isContested = (item: SharedRecord) => item.recordId === recordId;
  const offPage = data.contestedRecords;
  const current = (
    data.records.find(isContested) ??
    (offPage.kind === "loaded" ? offPage.records.find(isContested) : undefined)
  )?.body;
  if (current === undefined)
    return offPage.kind === "failed" ? { kind: "failed", text: LABELS.currentMemoryFailed } : null;
  return current._tag === "memory"
    ? { kind: "loaded", text: current.claim }
    : current._tag === "correction"
      ? { kind: "loaded", text: current.statement }
      : null;
}

function recordRow(record: SharedRecord, data: SharedContextAccountData, names: Names): RecordRow {
  const body = record.body;
  const isActiveRecordSuppression = (suppression: Suppression) =>
    suppression.state === "active" &&
    suppression.record.recordId === record.recordId &&
    suppression.record.revision === record.revision;
  const forgotten = (data.recordSuppressions ?? data.overview.suppressions).find(
    isActiveRecordSuppression,
  );
  const author = {
    user: "Added by you",
    routine: "From day dream",
    import: "Imported",
  }[record.author._tag];
  const provenance =
    forgotten !== undefined
      ? `${author} · Not used automatically`
      : body._tag === "review-item"
        ? `${author} · ${REVIEW_REASONS[body.reason]}`
        : author;
  const row = (
    kindLabel: string,
    scopeLabel: string,
    text: string,
    tone: Tone,
    decisions: ReadonlyArray<PanelAction>,
    more: ReadonlyArray<PanelAction>,
  ): RecordRow => {
    const title = shorten(text);
    const action = (intent: PanelAction) => named(`${intent.label}: ${title}`, intent);
    return {
      key: record.recordId,
      kind: body._tag,
      kindLabel,
      scopeLabel,
      text,
      currentMemory: null,
      provenance,
      tone,
      decisions: decisions.map(action),
      more: more.map(action),
      moreName: `More actions: ${title}`,
    };
  };
  const remove: PanelAction = {
    kind: "delete",
    label: "Delete",
    scope: { _tag: "record", recordId: record.recordId },
  };
  switch (body._tag) {
    case "memory":
      return row(
        forgotten === undefined ? "Memory" : "Forgotten memory",
        names.scope(body.scope),
        body.claim,
        forgotten === undefined ? "neutral" : "warning",
        [],
        [
          formAction(
            "Correct",
            memoryForm(
              {
                kind: "replace",
                scope: body.scope,
                statement: body.claim,
                supersedes: ref(record),
              },
              data,
            ),
          ),
          ...(body.scope._tag === "project" && forgotten === undefined
            ? [
                formAction(
                  "Remember for this project",
                  projectLessonForm(data.overview, body.scope.sharedProjectId, body.claim, null),
                ),
              ]
            : []),
          forgotten === undefined
            ? { kind: "forget", label: msg("Forget"), record: ref(record) }
            : control("Undo forgetting", {
                _tag: "reverse-suppression",
                suppressionId: forgotten.suppressionId,
                expectedChangedAt: forgotten.changedAt,
              }),
          ...body.evidence.map((evidence, index): PanelAction => ({
            kind: "query",
            label: mSource(msg`Evidence ${{ index: index + 1 }}`),
            query: { _tag: "source", sourceUnitId: evidence.sourceUnitId },
          })),
          remove,
        ],
      );
    case "correction":
      return row(
        "Your memory",
        names.scope(body.scope),
        body.statement,
        "info",
        [],
        [
          formAction(
            "Change",
            memoryForm(
              {
                kind: "replace",
                scope: body.scope,
                statement: body.statement,
                supersedes: ref(record),
              },
              data,
            ),
          ),
          remove,
        ],
      );
    case "accepted-plan":
      return row(
        "Accepted plan",
        names.project(body.sharedProjectId),
        body.items.map((item) => item.text).join("\n"),
        "success",
        [],
        [remove],
      );
    case "plan-proposal": {
      const project = names.project(body.sharedProjectId);
      const decide = (decision: "accept" | "reject"): UserControlCommand => ({
        _tag: "decide-proposal",
        proposal: ref(record),
        sharedProjectId: body.sharedProjectId,
        decision,
      });
      const accept = body.baseAccepted === null ? "Accept plan" : "Accept change";
      return row(
        "Plan proposal",
        project,
        body.items.map((item) => item.text).join("\n"),
        "warning",
        [control(accept, decide("accept")), control("Reject", decide("reject"))],
        [],
      );
    }
    case "progress":
      return row(
        "Progress",
        names.project(body.sharedProjectId),
        progressText(body, data.records),
        "neutral",
        [],
        [remove],
      );
    case "working-snapshot":
      return row(
        "Work snapshot",
        `${names.project(body.workScope.sharedProjectId)} · ${body.workScope.label}`,
        body.gaps.length === 0
          ? body.summary
          : `${body.summary}\n${plural(body.gaps.length, "history gap", "history gaps")}`,
        "neutral",
        [],
        [remove],
      );
    case "review-item": {
      const resolve = (
        resolution: "accept-candidate" | "keep-current" | "dismiss",
      ): UserControlCommand => ({ _tag: "resolve-review", reviewItem: ref(record), resolution });
      const contests = body.contests;
      const suggestion = row(
        "Suggestion",
        names.scope(body.scope),
        body.candidate,
        "warning",
        [
          control("Accept", resolve("accept-candidate")),
          ...(contests === null ? [] : [control("Keep current", resolve("keep-current"))]),
          control("Dismiss", resolve("dismiss")),
        ],
        [],
      );
      return {
        ...suggestion,
        currentMemory: contests === null ? null : currentMemory(contests.recordId, data),
      };
    }
    default: {
      const unhandled: never = body;
      return unhandled;
    }
  }
}
