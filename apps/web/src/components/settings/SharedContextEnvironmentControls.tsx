import { useAtomValue } from "@effect/atom-react";
import {
  SharedContextLocal,
  managedRelaySessionAtom,
  type ManagedRelaySession,
  type SharedContextPanel,
} from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts";
import type { ProviderRootGrant, UnitRange } from "@cocode/contracts/sharedContext";
import type {
  SharedContextPreviewEntry,
  SharedContextStatusResult,
} from "@cocode/contracts/sharedContextRpc";
import * as Result from "effect/Result";
import { useRef, useState } from "react";
import { sharedContextAccount, sharedContextLocal } from "../../cloud/sharedContextState";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const projectKey = (project: SharedContextPanel.PanelContext["projects"][number]) =>
  JSON.stringify([project.environmentId, project.localProjectId]);

export function SharedContextEnvironmentStatus({
  session,
  context,
  onStatus,
}: {
  readonly session: ManagedRelaySession;
  readonly context: SharedContextPanel.PanelContext;
  readonly onStatus: (environmentId: EnvironmentId, status: SharedContextStatusResult) => void;
}) {
  const check = useAtomCommand(sharedContextLocal.status, { reportFailure: false });
  const remove = useAtomCommand(sharedContextLocal.removeHeld, { reportFailure: false });
  const [selected, setSelected] = useState(
    context.projects[0] === undefined ? "" : projectKey(context.projects[0]),
  );
  const [status, setStatus] = useState<SharedContextStatusResult | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const project = context.projects.find((item) => projectKey(item) === selected);
  const canCheck = useAtomValue(
    sharedContextLocal.status.permissionAtom(project?.environmentId ?? null),
  );
  const canRemove = useAtomValue(
    sharedContextLocal.removeHeld.permissionAtom(project?.environmentId ?? null),
  );
  const isCurrent = () => appAtomRegistry.get(managedRelaySessionAtom) === session;
  async function refresh() {
    if (project === undefined || !isCurrent()) return;
    setBusy(true);
    setMessage(null);
    const result = await check({
      environmentId: project.environmentId,
      input: { projectId: project.localProjectId },
    });
    if (!isCurrent()) return;
    setBusy(false);
    if (result._tag === "Failure") {
      setMessage(
        "This connection cannot check shared context. Connect with settings access or update the environment.",
      );
      return;
    }
    if (result.value.projectId !== project.localProjectId) {
      setMessage("The project changed. Choose it again.");
      return;
    }
    setStatus(result.value);
    onStatus(project.environmentId, result.value);
  }
  async function clear() {
    if (project === undefined || status?.availability.kind !== "held" || !isCurrent()) return;
    setBusy(true);
    const result = await remove({
      environmentId: project.environmentId,
      input: { accountId: status.availability.accountId },
    });
    if (!isCurrent()) return;
    setBusy(false);
    setConfirmClear(false);
    if (result._tag === "Failure")
      setMessage("The held local data could not be cleared. Try again.");
    else {
      setMessage("Held local data cleared. Cloud history stays unchanged.");
      await refresh();
    }
  }
  return (
    <section className="space-y-3">
      <h3 className="font-medium">Environment sharing status</h3>
      <p className="text-sm text-muted-foreground">
        Account controls stay available while environments are offline. Connect an environment to
        review imports and local upload state.
      </p>
      <Select
        value={selected}
        onValueChange={(value) => {
          setSelected(value ?? "");
          setStatus(null);
          setConfirmClear(false);
        }}
        disabled={busy}
      >
        <SelectTrigger>
          <SelectValue placeholder="Choose a project on an environment" />
        </SelectTrigger>
        <SelectPopup>
          {context.projects.map((item) => (
            <SelectItem key={projectKey(item)} value={projectKey(item)}>
              {item.name} ·{" "}
              {context.environments.find(
                (environment) => environment.environmentId === item.environmentId,
              )?.name ?? "Environment"}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <Button
        size="sm"
        variant="outline"
        disabled={busy || project === undefined || !canCheck}
        onClick={() => void refresh()}
      >
        Check environment
      </Button>
      {status !== null ? (
        <p role="status" className="text-sm">
          {SharedContextLocal.statusText(status)}
        </p>
      ) : null}
      {message !== null ? (
        <p role="status" className="text-sm">
          {message}
        </p>
      ) : null}
      {status?.availability.kind === "held" ? (
        <div className="space-y-2">
          {confirmClear ? (
            <>
              <p className="text-sm">
                Clear held local shared data? Pending uploads will be discarded. Cloud history
                stays.
              </p>
              <Button
                variant="destructive"
                size="sm"
                disabled={busy || !canRemove}
                onClick={() => void clear()}
              >
                Clear held local data
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => setConfirmClear(false)}
              >
                Cancel
              </Button>
            </>
          ) : (
            <Button
              variant="outline"
              size="sm"
              disabled={busy || !canRemove}
              onClick={() => setConfirmClear(true)}
            >
              Clear held local data
            </Button>
          )}
        </div>
      ) : null}
    </section>
  );
}

export function SharedContextImportReview({
  session,
  root,
  context,
  links,
  onMessage,
}: {
  readonly session: ManagedRelaySession;
  readonly root: ProviderRootGrant;
  readonly context: SharedContextPanel.PanelContext;
  readonly links: Parameters<typeof SharedContextLocal.importTargets>[1];
  readonly onMessage: (message: string) => void;
}) {
  const scan = useAtomCommand(sharedContextLocal.preview, { reportFailure: false });
  const read = useAtomCommand(sharedContextLocal.text, { reportFailure: false });
  const enqueue = useAtomCommand(sharedContextLocal.enqueue, { reportFailure: false });
  const control = useAtomCommand(sharedContextAccount.control, { reportFailure: false });
  const query = useAtomCommand(sharedContextAccount.query, { reportFailure: false });
  const targets = SharedContextLocal.importTargets(context, links, root.environmentId);
  const [targetId, setTargetId] = useState(targets[0]?.localProjectId ?? "");
  const target = targets.find((item) => item.localProjectId === targetId);
  const [preview, setPreview] = useState<SharedContextLocal.ImportPreview | null>(null);
  const [selected, setSelected] = useState<Readonly<Record<string, ReadonlyArray<UnitRange>>>>({});
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(0);
  const [outcomePage, setOutcomePage] = useState(0);
  const [rangePages, setRangePages] = useState<Readonly<Record<string, number>>>({});
  const [content, setContent] = useState<{
    readonly entry: SharedContextPreviewEntry;
    readonly text: string;
    readonly offset: number;
    readonly next: number | null;
    readonly previous: ReadonlyArray<number>;
  } | null>(null);
  const requestVersion = useRef(0);
  const canScan = useAtomValue(sharedContextLocal.preview.permissionAtom(root.environmentId));
  const canRead = useAtomValue(sharedContextLocal.text.permissionAtom(root.environmentId));
  const canQueue = useAtomValue(sharedContextLocal.enqueue.permissionAtom(root.environmentId));
  const isCurrent = () => appAtomRegistry.get(managedRelaySessionAtom) === session;
  async function discover(continuation?: string) {
    if (target === undefined || !isCurrent()) return;
    const version = ++requestVersion.current;
    setBusy(true);
    onMessage("");
    const result = await scan({
      environmentId: root.environmentId,
      input: {
        projectId: target.localProjectId,
        rootId: root.rootId,
        ...(continuation === undefined ? {} : { continuation }),
      },
    });
    if (!isCurrent() || version !== requestVersion.current) return;
    setBusy(false);
    if (result._tag === "Failure") {
      onMessage(
        "This folder could not be reviewed. Check the environment and its settings access.",
      );
      return;
    }
    if (result.value.kind === "unavailable") {
      onMessage("Review is unavailable. Check the account, project link and folder approval.");
      return;
    }
    setPreview(result.value);
    setSelected({});
    setPage(0);
    setOutcomePage(0);
    setRangePages({});
    setContent(null);
  }
  async function readPage(
    entry: SharedContextPreviewEntry,
    offset: number,
    previous: ReadonlyArray<number>,
  ) {
    setBusy(true);
    const result = await read({
      environmentId: root.environmentId,
      input: {
        previewId: entry.previewId,
        artifactKey: entry.artifact.artifactKey,
        offset,
        maxBytes: 8_192,
      },
    });
    if (!isCurrent()) return;
    setBusy(false);
    if (result._tag === "Failure") {
      onMessage("Reviewed content could not be loaded. Try again.");
      return;
    }
    const checked = SharedContextLocal.checkedText(entry, result.value, offset);
    if (Result.isFailure(checked)) {
      onMessage(checked.failure.message);
      return;
    }
    setContent({
      entry,
      offset,
      text: checked.success.maskedText,
      next: checked.success.nextOffset,
      previous,
    });
  }
  function toggle(entry: SharedContextPreviewEntry) {
    setSelected((current) => {
      const next = { ...current };
      if (next[entry.artifact.artifactKey] === undefined)
        next[entry.artifact.artifactKey] = entry.ranges;
      else delete next[entry.artifact.artifactKey];
      return next;
    });
  }
  function range(key: string, index: number, edge: "first" | "last", value: string) {
    setSelected((current) => ({
      ...current,
      [key]: (current[key] ?? []).map((item, itemIndex) =>
        itemIndex === index
          ? { ...item, [edge]: value.trim() === "" ? Number.NaN : Number(value) }
          : item,
      ),
    }));
  }
  async function approve() {
    if (preview === null || target === undefined) return;
    setBusy(true);
    const result = await SharedContextLocal.approveImport(
      {
        accountId: session.accountId,
        environmentId: root.environmentId,
        sharedProjectId: target.sharedProjectId,
        rootId: root.rootId,
        preview,
        selected: Object.entries(selected).map(([artifactKey, ranges]) => ({
          artifactKey,
          ranges,
        })),
      },
      {
        isCurrent,
        control: (command) => control({ session, command }),
        query: (request) => query({ session, query: request }),
        enqueue: (input) => enqueue({ environmentId: root.environmentId, input }),
      },
    );
    if (!isCurrent()) return;
    setBusy(false);
    onMessage(result.message);
    if (result.queued) setSelected({});
  }
  return (
    <div className="space-y-4">
      <h3 className="font-medium">Review import · {root.originLabel}</h3>
      <p className="text-sm text-muted-foreground">
        Files stay local until you approve this exact selection. Check reviewed text for secrets.
        Imported memories and plans stay suggestions.
      </p>
      <Select
        value={targetId}
        onValueChange={(value) => {
          requestVersion.current += 1;
          setTargetId(value ?? "");
          setPreview(null);
          setSelected({});
          setContent(null);
        }}
        disabled={busy}
      >
        <SelectTrigger>
          <SelectValue placeholder="Choose a linked project" />
        </SelectTrigger>
        <SelectPopup>
          {targets.map((item) => (
            <SelectItem key={item.localProjectId} value={item.localProjectId}>
              {item.name}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {targets.length === 0 ? (
        <p className="text-sm">Link a project in this environment before importing.</p>
      ) : null}
      <Button
        size="sm"
        variant="outline"
        disabled={busy || target === undefined || !canScan}
        onClick={() => void discover()}
      >
        Build preview
      </Button>
      {preview !== null ? (
        <>
          <p role="status" className="text-sm">
            {preview.volume.contentFilesRead} files read for review ·{" "}
            {(preview.volume.reviewedBytes / 1_048_576).toFixed(1)} MiB ·{" "}
            {preview.coverage === "partial" ? "Partial coverage" : "Scan complete"}
          </p>
          {preview.omittedEntries > 0 || preview.omittedOutcomes > 0 ? (
            <p className="text-sm">
              {preview.omittedEntries} preview entries and {preview.omittedOutcomes} outcomes could
              not fit. Use a smaller folder for a fuller review.
            </p>
          ) : null}
          {preview.outcomes
            .filter((outcome) => outcome.kind !== "artifact")
            .slice(outcomePage * 20, (outcomePage + 1) * 20)
            .map((outcome) => (
              <p
                key={`${outcome.kind}-${outcome.relativePath}`}
                className="text-xs text-muted-foreground"
              >
                {outcome.relativePath}:{" "}
                {outcome.kind === "limit"
                  ? "Scan limit reached"
                  : outcome.kind === "unreadable"
                    ? "Could not read"
                    : outcome.kind === "unsupported"
                      ? "Unsupported format"
                      : "Excluded"}
              </p>
            ))}
          {preview.outcomes.filter((outcome) => outcome.kind !== "artifact").length > 20 ? (
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy || outcomePage === 0}
                onClick={() => setOutcomePage(outcomePage - 1)}
              >
                Previous outcomes
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={
                  busy ||
                  (outcomePage + 1) * 20 >=
                    preview.outcomes.filter((outcome) => outcome.kind !== "artifact").length
                }
                onClick={() => setOutcomePage(outcomePage + 1)}
              >
                Next outcomes
              </Button>
            </div>
          ) : null}
          {preview.entries.slice(page * 10, (page + 1) * 10).map((entry) => (
            <div key={entry.artifact.artifactKey} className="space-y-2 border-t pt-3">
              <div className="flex items-center justify-between gap-3">
                <p className="break-all text-sm font-medium">{entry.artifact.relativePath}</p>
                <Switch
                  aria-label={`Select ${entry.artifact.relativePath}`}
                  checked={selected[entry.artifact.artifactKey] !== undefined}
                  disabled={busy || entry.sourceKind === "unsupported" || entry.ranges.length === 0}
                  onCheckedChange={() => toggle(entry)}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                {entry.sourceKind === "unsupported"
                  ? "Unsupported"
                  : `${entry.sourceKind.replaceAll("-", " ")} source`}{" "}
                · {entry.masking.length} masked ranges
              </p>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !canRead}
                onClick={() =>
                  setContent({
                    entry,
                    text: entry.reviewedMaskedText,
                    offset: 0,
                    next: entry.nextTextOffset,
                    previous: [],
                  })
                }
              >
                Read reviewed text
              </Button>
              {(selected[entry.artifact.artifactKey] ?? [])
                .slice(
                  (rangePages[entry.artifact.artifactKey] ?? 0) * 8,
                  ((rangePages[entry.artifact.artifactKey] ?? 0) + 1) * 8,
                )
                .map((item, index) => (
                  <div
                    key={`${entry.artifact.artifactKey}-${entry.ranges[(rangePages[entry.artifact.artifactKey] ?? 0) * 8 + index]?.first}`}
                    className="grid grid-cols-2 gap-2"
                  >
                    <label className="space-y-1 text-xs">
                      First source item
                      <Input
                        type="number"
                        min={0}
                        value={Number.isFinite(item.first) ? item.first : ""}
                        disabled={busy}
                        onChange={(event) =>
                          range(
                            entry.artifact.artifactKey,
                            (rangePages[entry.artifact.artifactKey] ?? 0) * 8 + index,
                            "first",
                            event.target.value,
                          )
                        }
                      />
                    </label>
                    <label className="space-y-1 text-xs">
                      Last source item
                      <Input
                        type="number"
                        min={0}
                        value={Number.isFinite(item.last) ? item.last : ""}
                        disabled={busy}
                        onChange={(event) =>
                          range(
                            entry.artifact.artifactKey,
                            (rangePages[entry.artifact.artifactKey] ?? 0) * 8 + index,
                            "last",
                            event.target.value,
                          )
                        }
                      />
                    </label>
                  </div>
                ))}
              {(selected[entry.artifact.artifactKey]?.length ?? 0) > 8 ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || (rangePages[entry.artifact.artifactKey] ?? 0) === 0}
                    onClick={() =>
                      setRangePages((current) => ({
                        ...current,
                        [entry.artifact.artifactKey]:
                          (current[entry.artifact.artifactKey] ?? 0) - 1,
                      }))
                    }
                  >
                    Previous ranges
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={
                      busy ||
                      ((rangePages[entry.artifact.artifactKey] ?? 0) + 1) * 8 >=
                        (selected[entry.artifact.artifactKey]?.length ?? 0)
                    }
                    onClick={() =>
                      setRangePages((current) => ({
                        ...current,
                        [entry.artifact.artifactKey]:
                          (current[entry.artifact.artifactKey] ?? 0) + 1,
                      }))
                    }
                  >
                    Next ranges
                  </Button>
                </div>
              ) : null}
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || page === 0}
              onClick={() => setPage(page - 1)}
            >
              Previous files
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || (page + 1) * 10 >= preview.entries.length}
              onClick={() => setPage(page + 1)}
            >
              Next files
            </Button>
            {preview.continuation !== null ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void discover(preview.continuation ?? undefined)}
              >
                Scan next batch
              </Button>
            ) : null}
          </div>
          {content !== null ? (
            <div className="space-y-2">
              <h4 className="text-sm font-medium">
                Reviewed text · {content.entry.artifact.relativePath}
              </h4>
              <Textarea readOnly value={content.text} aria-label="Immutable reviewed import text" />
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || content.previous.length === 0}
                  onClick={() => {
                    const previous = content.previous.at(-1);
                    if (previous !== undefined)
                      void readPage(content.entry, previous, content.previous.slice(0, -1));
                  }}
                >
                  Previous text
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || content.next === null}
                  onClick={() => {
                    if (content.next !== null)
                      void readPage(content.entry, content.next, [
                        ...content.previous,
                        content.offset,
                      ]);
                  }}
                >
                  Next text
                </Button>
              </div>
            </div>
          ) : null}
          <Button
            disabled={busy || !canQueue || Object.keys(selected).length === 0}
            onClick={() => void approve()}
          >
            Approve selected import
          </Button>
        </>
      ) : null}
    </div>
  );
}
