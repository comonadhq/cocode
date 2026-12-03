import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { IssueMemoryDrafts } from "@cocode/client-runtime/relay";
import { issueIdentityKey } from "@cocode/client-runtime/state/issues";
import { squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import type { EnvironmentId, IssueDetail, IssueRef } from "@cocode/contracts";
import {
  IdempotencyKey,
  SharedProjectId,
  type DirectAccountControlCommand,
} from "@cocode/contracts/sharedContext";
import { BrainIcon } from "lucide-react";
import { useContext, useRef, useState } from "react";

import { sharedContextAccount } from "~/cloud/sharedContextState";
import { randomUUID } from "~/lib/utils";
import { issueEnvironment } from "~/state/issues";
import { useAtomCommand } from "~/state/use-atom-command";

import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { readableFailure } from "../pullRequest/pullRequestDetail.logic";

const PERSONAL_TARGET_VALUE = "__personal__";

export function IssueMemoriseButton({
  environmentId,
  reference,
  detail,
}: {
  readonly environmentId: EnvironmentId;
  readonly reference: IssueRef;
  readonly detail: IssueDetail;
}) {
  const canDraft = useAtomValue(issueEnvironment.memoryDrafts.permissionAtom(environmentId));
  const accountView = useAtomValue(sharedContextAccount.accountAtom);

  const fullRef: IssueRef = {
    ...reference,
    host: reference.host ?? detail.host,
  };
  const issueKey = issueIdentityKey(environmentId, fullRef);
  const accountId = accountView.kind === "ready" ? accountView.session.accountId : null;
  const relayOrigin = accountView.kind === "ready" ? accountView.partition.relayOrigin : null;

  if (!canDraft || (accountView.kind !== "ready" && accountView.kind !== "loading")) {
    return null;
  }

  return (
    <IssueMemoriseSession
      key={`${issueKey}\u0000${accountId ?? ""}\u0000${relayOrigin ?? ""}`}
      environmentId={environmentId}
      fullRef={fullRef}
      issueKey={issueKey}
      detail={detail}
    />
  );
}

function IssueMemoriseSession({
  environmentId,
  fullRef,
  issueKey,
  detail,
}: {
  readonly environmentId: EnvironmentId;
  readonly fullRef: IssueRef;
  readonly issueKey: string;
  readonly detail: IssueDetail;
}) {
  const registry = useContext(RegistryContext);
  const accountView = useAtomValue(sharedContextAccount.accountAtom);
  const pendingBatches = useAtomValue(sharedContextAccount.pendingBatchesAtom);
  const pendingSingles = useAtomValue(IssueMemoryDrafts.pendingSingleMemorySavesAtom);
  const runDrafts = useAtomCommand(issueEnvironment.memoryDrafts, { reportFailure: false });
  const runControl = useAtomCommand(sharedContextAccount.control, { reportFailure: false });

  const session = accountView.kind === "ready" ? accountView.session : null;
  const accountId = session?.accountId ?? null;
  const relayOrigin = accountView.kind === "ready" ? accountView.partition.relayOrigin : null;
  const overview = accountView.kind === "ready" ? accountView.overview : null;
  const link = IssueMemoryDrafts.resolveIssueProjectLinkSnapshot(
    overview,
    environmentId,
    fullRef.projectId,
    pendingBatches,
    IssueMemoryDrafts.getPendingSingleMemorySave(pendingSingles, accountId, relayOrigin),
  );

  const [rawState, setRawState] = useState<IssueMemoryDrafts.IssueMemoryDraftSessionState>(() =>
    IssueMemoryDrafts.createClosedDraftState(issueKey, accountId),
  );
  const savingRef = useRef(false);
  const state = IssueMemoryDrafts.syncDraftContext(rawState, { issueKey, accountId, link });

  const startLoad = (includeInternalNotes: boolean) => {
    const next = IssueMemoryDrafts.startDraftRequest(state, {
      issueKey,
      accountId,
      includeInternalNotes,
      link,
    });
    const token = next.requestToken;
    setRawState(next);
    void runDrafts({
      environmentId,
      input: {
        ...fullRef,
        ...(includeInternalNotes ? { includeInternalNotes: true } : {}),
      },
    }).then((result) => {
      const liveAccount = registry.get(sharedContextAccount.accountAtom);
      const liveAccountId = liveAccount.kind === "ready" ? liveAccount.session.accountId : null;
      const liveRelayOrigin =
        liveAccount.kind === "ready" ? liveAccount.partition.relayOrigin : null;
      if (liveAccountId !== accountId || liveRelayOrigin !== relayOrigin) {
        return;
      }
      const liveOverview = liveAccount.kind === "ready" ? liveAccount.overview : null;
      const liveLink = IssueMemoryDrafts.resolveIssueProjectLinkSnapshot(
        liveOverview,
        environmentId,
        fullRef.projectId,
        registry.get(sharedContextAccount.pendingBatchesAtom),
        IssueMemoryDrafts.getPendingSingleMemorySave(
          registry.get(IssueMemoryDrafts.pendingSingleMemorySavesAtom),
          accountId,
          relayOrigin,
        ),
      );
      if (result._tag === "Failure") {
        const message = readableFailure(
          squashAtomCommandFailure(result),
          "Could not extract memories from this issue.",
        );
        setRawState((latest) =>
          IssueMemoryDrafts.receiveDraftError(latest, {
            requestToken: token,
            issueKey,
            accountId,
            message,
          }),
        );
        return;
      }
      setRawState((latest) =>
        IssueMemoryDrafts.receiveDraftResult(latest, {
          requestToken: token,
          issueKey,
          accountId,
          result: result.value,
          link: liveLink,
        }),
      );
    });
  };

  const close = () => {
    if (state.saving) return;
    setRawState(
      IssueMemoryDrafts.createClosedDraftState(issueKey, accountId, state.requestToken + 1),
    );
  };

  const editingLocked = IssueMemoryDrafts.isDraftEditingLocked(state);
  const pendingReconcile = state.unresolvedBatch || state.pendingSingle !== null;
  const saveDisabled =
    !IssueMemoryDrafts.canSaveDrafts(state) ||
    (state.unresolvedBatch && !link.batchControlSupported);

  const handleSave = () => {
    if (savingRef.current || session === null || saveDisabled) return;
    savingRef.current = true;
    const token = state.requestToken;
    const beforeSavedCount = state.savedCount;
    setRawState({ ...state, saving: true, errorMessage: null });
    void IssueMemoryDrafts.executeDraftSave({
      state: { ...state, saving: true },
      environmentId,
      projectId: fullRef.projectId,
      link,
      createIdempotencyKey: () => IdempotencyKey.make(randomUUID()),
      sendControl: async (
        command: DirectAccountControlCommand,
        options?: { readonly idempotencyKey?: IdempotencyKey },
      ) => {
        const res = await runControl({
          session,
          command,
          ...(options?.idempotencyKey === undefined
            ? {}
            : { idempotencyKey: options.idempotencyKey }),
        });
        if (res._tag === "Failure") {
          return IssueMemoryDrafts.classifyControlError(squashAtomCommandFailure(res), {
            pendingBatches: registry.get(sharedContextAccount.pendingBatchesAtom),
          });
        }
        return { _tag: "receipt", receipt: res.value };
      },
    })
      .then((next) => {
        if (next.pendingSingle !== null) {
          IssueMemoryDrafts.setPendingSingleMemorySave(registry, accountId, relayOrigin, {
            command: next.pendingSingle.command,
            idempotencyKey: next.pendingSingle.idempotencyKey,
          });
        } else if (state.pendingSingle !== null) {
          IssueMemoryDrafts.setPendingSingleMemorySave(registry, accountId, relayOrigin, null);
        }
        const liveAccount = registry.get(sharedContextAccount.accountAtom);
        const liveAccountId = liveAccount.kind === "ready" ? liveAccount.session.accountId : null;
        const liveRelayOrigin =
          liveAccount.kind === "ready" ? liveAccount.partition.relayOrigin : null;
        const liveOverview = liveAccount.kind === "ready" ? liveAccount.overview : null;
        const liveLink = IssueMemoryDrafts.resolveIssueProjectLinkSnapshot(
          liveOverview,
          environmentId,
          fullRef.projectId,
          registry.get(sharedContextAccount.pendingBatchesAtom),
          IssueMemoryDrafts.getPendingSingleMemorySave(
            registry.get(IssueMemoryDrafts.pendingSingleMemorySavesAtom),
            accountId,
            relayOrigin,
          ),
        );
        const syncedNext = IssueMemoryDrafts.syncDraftContext(next, {
          issueKey,
          accountId,
          link: liveLink,
        });
        if (
          syncedNext.savedCount > beforeSavedCount ||
          (state.linkProject && !syncedNext.linkProject) ||
          (state.unresolvedBatch && !syncedNext.unresolvedBatch) ||
          (state.pendingSingle !== null && syncedNext.pendingSingle === null)
        ) {
          sharedContextAccount.refresh(registry);
        }
        const doneAll =
          syncedNext.errorMessage === null &&
          syncedNext.items.length === 0 &&
          !syncedNext.unresolvedBatch &&
          syncedNext.pendingSingle === null;
        if (doneAll && liveAccountId === accountId && liveRelayOrigin === relayOrigin) {
          toastManager.add({
            type: "success",
            title:
              syncedNext.savedCount === 0
                ? "Reconciled pending memory batch"
                : syncedNext.savedCount === 1
                  ? "Saved 1 memory to shared context"
                  : `Saved ${syncedNext.savedCount} memories to shared context`,
          });
        }
        setRawState((latest) => {
          if (
            liveAccountId !== accountId ||
            liveRelayOrigin !== relayOrigin ||
            latest.requestToken !== token ||
            latest.issueKey !== issueKey ||
            latest.accountId !== accountId
          ) {
            return latest;
          }
          return doneAll
            ? IssueMemoryDrafts.createClosedDraftState(issueKey, accountId, token + 1)
            : syncedNext;
        });
      })
      .finally(() => {
        savingRef.current = false;
      });
  };

  const selectedCount = IssueMemoryDrafts.selectedValidDrafts(state).length;
  const targetItems = [
    ...link.sharedProjects.map((project) => ({
      value: project.sharedProjectId,
      label: `Project: ${project.name}`,
    })),
    { value: PERSONAL_TARGET_VALUE, label: "Personal memory" },
  ];
  const activeTarget = state.target;
  const currentTargetValue =
    activeTarget._tag === "project" ? activeTarget.sharedProjectId : PERSONAL_TARGET_VALUE;
  const targetProjectName =
    activeTarget._tag === "project"
      ? (link.sharedProjects.find(
          (project) => project.sharedProjectId === activeTarget.sharedProjectId,
        )?.name ?? "this shared project")
      : null;

  return (
    <>
      <Button
        size="xs"
        variant="outline"
        disabled={accountView.kind !== "ready"}
        onClick={() => startLoad(false)}
      >
        <BrainIcon aria-hidden className="size-3" />
        Memorise
      </Button>

      {state.phase !== "closed" ? (
        <Dialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) close();
          }}
        >
          <DialogPopup showCloseButton={!state.saving}>
            <DialogHeader>
              <DialogTitle>Memorise {detail.displayKey}</DialogTitle>
              <DialogDescription>
                Review extracted memories before saving them to shared context.
              </DialogDescription>
            </DialogHeader>

            <DialogPanel>
              {detail.capabilities.internalComments === true ? (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 px-3 py-2">
                  <div className="min-w-0">
                    <Label htmlFor="issue-memorise-internal-notes">Include internal notes</Label>
                    <p className="text-xs text-muted-foreground">
                      Jira Service Management internal notes stay excluded unless you turn this on.
                    </p>
                  </div>
                  <Switch
                    id="issue-memorise-internal-notes"
                    size="sm"
                    checked={state.includeInternalNotes}
                    disabled={state.phase === "loading" || editingLocked}
                    onCheckedChange={(checked) => startLoad(checked)}
                  />
                </div>
              ) : null}

              {pendingReconcile ? (
                <Alert variant="warning">
                  <AlertTitle>
                    {state.pendingSingle !== null
                      ? "Pending save needs confirmation"
                      : "Pending batch needs confirmation"}
                  </AlertTitle>
                  <AlertDescription>
                    {state.pendingSingle !== null
                      ? "A previous memory save did not receive a reply. Editing is locked until you retry and confirm it."
                      : link.batchControlSupported
                        ? "An earlier batch save did not receive a reply. Editing is locked until you retry and confirm it."
                        : "An earlier batch save could not be confirmed because this relay no longer supports batch saves. Wait until batch saves are available again."}
                  </AlertDescription>
                </Alert>
              ) : null}

              {state.legacyRelay ? (
                <Alert variant="warning">
                  <AlertTitle>Legacy relay mode</AlertTitle>
                  <AlertDescription>
                    This relay saves selected memories one by one. Update CoCode Connect for batch
                    saves.
                  </AlertDescription>
                </Alert>
              ) : null}

              {state.relinkPending ? (
                <Alert variant="warning">
                  <AlertTitle>Project link changed</AlertTitle>
                  <AlertDescription>
                    <div className="flex flex-col gap-2">
                      <span>
                        This project&apos;s shared-context link changed while drafts were open.
                        Confirm the destination before saving.
                      </span>
                      <div>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={
                            state.saving ||
                            state.pendingBatch !== null ||
                            state.pendingSingle !== null
                          }
                          onClick={() =>
                            setRawState((latest) =>
                              IssueMemoryDrafts.confirmRelinkTarget(latest, link),
                            )
                          }
                        >
                          Confirm target
                        </Button>
                      </div>
                    </div>
                  </AlertDescription>
                </Alert>
              ) : null}

              {state.phase === "loading" ? (
                <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
                  <Spinner />
                  <span>Extracting memory drafts from issue history…</span>
                </div>
              ) : null}

              {state.phase === "unavailable" ? (
                <Alert variant="warning">
                  <AlertTitle>
                    {state.unavailableReason === "no-text-generation-model"
                      ? "No text generation model ready"
                      : "Could not generate memory drafts"}
                  </AlertTitle>
                  <AlertDescription>
                    {state.unavailableReason === "no-text-generation-model"
                      ? "Configure a ready provider model in Settings to extract issue memories."
                      : "The text generation model did not return drafts. Try again."}
                  </AlertDescription>
                </Alert>
              ) : null}

              {state.phase === "error" && state.errorMessage !== null ? (
                <Alert variant="error">
                  <AlertTitle>Could not extract drafts</AlertTitle>
                  <AlertDescription>{state.errorMessage}</AlertDescription>
                </Alert>
              ) : null}

              {state.phase === "ready" ? (
                <>
                  {state.coverage !== null ? (
                    <p className="text-xs text-muted-foreground">
                      {IssueMemoryDrafts.formatCoverageSummary(state.coverage)}
                    </p>
                  ) : null}

                  {state.errorMessage !== null ? (
                    <Alert variant="error">
                      <AlertTitle>Some memories were not saved</AlertTitle>
                      <AlertDescription>{state.errorMessage}</AlertDescription>
                    </Alert>
                  ) : null}

                  <div className="space-y-2">
                    <Label htmlFor="issue-memorise-target">Save destination</Label>
                    <Select
                      id="issue-memorise-target"
                      value={currentTargetValue}
                      items={targetItems}
                      disabled={editingLocked}
                      onValueChange={(nextValue) => {
                        if (nextValue === null) return;
                        const nextTarget: IssueMemoryDrafts.IssueMemorySaveTarget =
                          nextValue === PERSONAL_TARGET_VALUE
                            ? { _tag: "personal" }
                            : {
                                _tag: "project",
                                sharedProjectId: SharedProjectId.make(nextValue),
                              };
                        setRawState((latest) =>
                          IssueMemoryDrafts.selectSaveTarget(latest, nextTarget, link),
                        );
                      }}
                    >
                      <SelectTrigger aria-label="Save destination">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectPopup>
                        {targetItems.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>

                    {link.canLinkProject &&
                    state.pendingLinkKey === null &&
                    state.target._tag === "project" &&
                    targetProjectName !== null ? (
                      <label className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Checkbox
                          checked={state.linkProject}
                          disabled={editingLocked}
                          onCheckedChange={(checked) =>
                            setRawState((latest) =>
                              IssueMemoryDrafts.setLinkProjectOption(
                                latest,
                                checked === true,
                                link,
                              ),
                            )
                          }
                        />
                        <span>Also link this project to {targetProjectName}</span>
                      </label>
                    ) : null}
                  </div>

                  {state.items.length === 0 ? (
                    <p className="py-4 text-sm text-muted-foreground">
                      No durable memories found in this issue.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {state.items.map((item, index) => (
                        <div
                          key={item.id}
                          className="space-y-2 rounded-lg border border-border/60 p-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <label className="flex items-center gap-2 text-xs font-medium">
                              <Checkbox
                                aria-label={`Select memory ${index + 1}`}
                                checked={item.selected}
                                disabled={editingLocked}
                                onCheckedChange={() =>
                                  setRawState((latest) =>
                                    IssueMemoryDrafts.toggleDraftSelected(latest, item.id),
                                  )
                                }
                              />
                              <span>Memory {index + 1}</span>
                            </label>
                            <Badge
                              size="sm"
                              variant={item.certainty === "clear" ? "secondary" : "warning"}
                            >
                              {item.certainty === "clear" ? "Clear" : "Uncertain"}
                            </Badge>
                          </div>
                          <Textarea
                            aria-label={`Memory ${index + 1} statement`}
                            value={item.statement}
                            disabled={editingLocked}
                            rows={2}
                            onChange={(event) =>
                              setRawState((latest) =>
                                IssueMemoryDrafts.updateDraftStatement(
                                  latest,
                                  item.id,
                                  event.target.value,
                                ),
                              )
                            }
                          />
                          {item.lastError !== null ? (
                            <p className="text-xs text-destructive">{item.lastError}</p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : null}
            </DialogPanel>

            <DialogFooter>
              <Button variant="outline" disabled={state.saving} onClick={close}>
                Cancel
              </Button>
              {state.phase === "error" || state.phase === "unavailable" ? (
                <Button onClick={() => startLoad(state.includeInternalNotes)}>Try again</Button>
              ) : state.phase === "ready" && (state.items.length > 0 || pendingReconcile) ? (
                <Button disabled={saveDisabled} onClick={handleSave}>
                  {pendingReconcile
                    ? state.saving
                      ? "Retrying…"
                      : "Retry pending save"
                    : state.saving
                      ? "Saving…"
                      : selectedCount === 1
                        ? "Save 1 memory"
                        : `Save ${selectedCount} memories`}
                </Button>
              ) : null}
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}
