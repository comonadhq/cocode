import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { IssueMemoryDrafts } from "@cocode/client-runtime/relay";
import { issueIdentityKey } from "@cocode/client-runtime/state/issues";
import { squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { IssueDetail, IssueRef } from "@cocode/contracts/issue";
import { IdempotencyKey, type DirectAccountControlCommand } from "@cocode/contracts/sharedContext";
import { part, plural, T, useGT, Var } from "gt-react-native";
import { useContext, useRef, useState } from "react";
import { Pressable, ScrollView, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { Notice } from "../../components/ui/Notice";
import { Sheet } from "../../components/ui/Sheet";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { Toast } from "../../components/ui/Toast";
import { uuidv4 } from "../../lib/uuid";
import { sharedContextAccount } from "../cloud/sharedContextState";
import { issueEnvironment } from "../../state/issues";
import { useAtomCommand } from "../../state/use-atom-command";
import { issueCommandError } from "./issuePresentation";

export function useIssueMemorise(props: {
  readonly environmentId: EnvironmentId;
  readonly reference: IssueRef;
  readonly detail: IssueDetail | null;
}) {
  const { environmentId, reference, detail } = props;
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const insets = useSafeAreaInsets();
  const canDraft = useAtomValue(issueEnvironment.memoryDrafts.permissionAtom(environmentId));
  const accountView = useAtomValue(sharedContextAccount.accountAtom);
  const pendingBatches = useAtomValue(sharedContextAccount.pendingBatchesAtom);
  const pendingSingles = useAtomValue(IssueMemoryDrafts.pendingSingleMemorySavesAtom);
  const runDrafts = useAtomCommand(issueEnvironment.memoryDrafts, { reportFailure: false });
  const runControl = useAtomCommand(sharedContextAccount.control, { reportFailure: false });

  const fullRef: IssueRef = {
    ...reference,
    ...(reference.host !== undefined
      ? { host: reference.host }
      : detail?.host !== undefined
        ? { host: detail.host }
        : {}),
  };
  const issueKey = issueIdentityKey(environmentId, fullRef);
  const session = accountView.kind === "ready" ? accountView.session : null;
  const accountId = session?.accountId ?? null;
  const relayOrigin = accountView.kind === "ready" ? accountView.partition.relayOrigin : null;
  const overview = accountView.kind === "ready" ? accountView.overview : null;
  const link = IssueMemoryDrafts.resolveIssueProjectLinkSnapshot(
    overview,
    environmentId,
    reference.projectId,
    pendingBatches,
    IssueMemoryDrafts.getPendingSingleMemorySave(pendingSingles, accountId, relayOrigin),
  );

  const [rawState, setRawState] = useState<IssueMemoryDrafts.IssueMemoryDraftSessionState>(() =>
    IssueMemoryDrafts.createClosedDraftState(issueKey, accountId),
  );
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const savingRef = useRef(false);
  const state = IssueMemoryDrafts.syncDraftContext(rawState, { issueKey, accountId, link });
  if (rawState.issueKey !== issueKey || rawState.accountId !== accountId) {
    setRawState(state);
  }

  const available = canDraft && detail !== null && accountView.kind === "ready";

  const startLoad = (includeInternalNotes: boolean) => {
    if (!available) return;
    setSavedNotice(null);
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
        reference.projectId,
        registry.get(sharedContextAccount.pendingBatchesAtom),
        IssueMemoryDrafts.getPendingSingleMemorySave(
          registry.get(IssueMemoryDrafts.pendingSingleMemorySavesAtom),
          accountId,
          relayOrigin,
        ),
      );
      if (result._tag === "Failure") {
        const message =
          issueCommandError(result) ?? gt`Could not extract memories from this issue.`;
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
      projectId: reference.projectId,
      link,
      createIdempotencyKey: () => IdempotencyKey.make(uuidv4()),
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
          reference.projectId,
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
          setSavedNotice(
            syncedNext.savedCount === 0
              ? gt`Reconciled pending memory batch`
              : gt`${plural(
                  { count: syncedNext.savedCount },
                  {
                    one: part`Saved ${{ count: syncedNext.savedCount }} memory to shared context`,
                    other: part`Saved ${{ count: syncedNext.savedCount }} memories to shared context`,
                  },
                )}`,
          );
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
  const activeTarget = state.target;
  const targetProjectName =
    activeTarget._tag === "project"
      ? (link.sharedProjects.find(
          (project) => project.sharedProjectId === activeTarget.sharedProjectId,
        )?.name ?? gt`this shared project`)
      : null;

  const sheet = (
    <>
      {savedNotice !== null ? (
        <View
          pointerEvents="box-none"
          className="absolute inset-x-4 z-[100]"
          style={{ bottom: Math.max(insets.bottom, 12) + 8 }}
        >
          <Toast message={savedNotice} tone="success" onDismiss={() => setSavedNotice(null)} />
        </View>
      ) : null}
      {state.phase !== "closed" && detail !== null ? (
        <Sheet
          title={gt`Memorise ${{ displayKey: detail.displayKey }}`}
          onClose={close}
          dismissDisabled={state.saving}
        >
          <ScrollView
            className="flex-1 bg-sheet-solid"
            contentInsetAdjustmentBehavior="automatic"
            keyboardShouldPersistTaps="handled"
            contentContainerClassName="gap-4 p-5"
            contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
          >
            <Text className="text-sm text-foreground-muted">
              <T>Review extracted memories before saving them to shared context.</T>
            </Text>

            {detail.capabilities.internalComments === true ? (
              <View className="flex-row items-center justify-between gap-3 rounded-2xl bg-grouped-card px-4 py-3">
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="text-sm font-cocode-medium">
                    <T>Include internal notes</T>
                  </Text>
                  <Text className="text-xs text-foreground-muted">
                    <T>Jira Service Management internal notes stay excluded unless turned on.</T>
                  </Text>
                </View>
                <ThemedSwitch
                  accessibilityLabel={gt`Include internal notes`}
                  value={state.includeInternalNotes}
                  disabled={state.phase === "loading" || editingLocked}
                  onValueChange={(nextValue) => startLoad(nextValue)}
                />
              </View>
            ) : null}

            {pendingReconcile ? (
              <Notice
                message={
                  state.pendingSingle !== null
                    ? gt`A previous memory save did not receive a reply. Editing is locked until you retry and confirm it.`
                    : link.batchControlSupported
                      ? gt`An earlier batch save did not receive a reply. Editing is locked until you retry and confirm it.`
                      : gt`An earlier batch save could not be confirmed because this relay no longer supports batch saves. Wait until batch saves are available again.`
                }
                icon="exclamationmark.triangle"
              />
            ) : null}

            {state.legacyRelay ? (
              <Notice
                message={gt`Legacy relay mode: selected memories save one by one. Update CoCode Connect for batch saves.`}
                icon="exclamationmark.triangle"
              />
            ) : null}

            {state.relinkPending ? (
              <View className="gap-2 rounded-2xl bg-grouped-card p-4">
                <Text className="text-sm font-cocode-medium">
                  <T>Project link changed</T>
                </Text>
                <Text className="text-xs text-foreground-muted">
                  <T>
                    This project&apos;s shared-context link changed while drafts were open. Confirm
                    the destination before saving.
                  </T>
                </Text>
                <Button
                  label={gt`Confirm target`}
                  tone="secondary"
                  size="compact"
                  disabled={
                    state.saving || state.pendingBatch !== null || state.pendingSingle !== null
                  }
                  onPress={() =>
                    setRawState((latest) => IssueMemoryDrafts.confirmRelinkTarget(latest, link))
                  }
                />
              </View>
            ) : null}

            {state.phase === "loading" ? (
              <View className="items-center gap-3 py-8">
                <AppActivityIndicator colorClassName="accent-icon" />
                <Text className="text-sm text-foreground-muted">
                  <T>Extracting memory drafts from issue history…</T>
                </Text>
              </View>
            ) : null}

            {state.phase === "unavailable" ? (
              <View className="gap-3">
                <Notice
                  message={
                    state.unavailableReason === "no-text-generation-model"
                      ? gt`No text generation model is ready. Configure a provider model in Settings.`
                      : gt`Could not generate memory drafts right now. Try again.`
                  }
                  icon="exclamationmark.triangle"
                />
                <Button
                  label={gt`Try again`}
                  tone="primary"
                  fullWidth
                  onPress={() => startLoad(state.includeInternalNotes)}
                />
              </View>
            ) : null}

            {state.phase === "error" && state.errorMessage !== null ? (
              <View className="gap-3">
                <Notice message={state.errorMessage} tone="danger" icon="exclamationmark.circle" />
                <Button
                  label={gt`Try again`}
                  tone="primary"
                  fullWidth
                  onPress={() => startLoad(state.includeInternalNotes)}
                />
              </View>
            ) : null}

            {state.phase === "ready" ? (
              <View className="gap-4">
                {state.coverage !== null ? (
                  <Text className="text-xs text-foreground-muted">
                    {IssueMemoryDrafts.formatCoverageSummary(state.coverage)}
                  </Text>
                ) : null}

                {state.errorMessage !== null ? (
                  <Notice
                    message={state.errorMessage}
                    tone="danger"
                    icon="exclamationmark.circle"
                  />
                ) : null}

                <View className="gap-2">
                  <Text className="text-xs font-cocode-medium text-foreground-muted">
                    <T>Save destination</T>
                  </Text>
                  <View className="flex-row flex-wrap gap-2">
                    {link.sharedProjects.map((project) => (
                      <Chip
                        key={project.sharedProjectId}
                        label={project.name}
                        selected={
                          state.target._tag === "project" &&
                          state.target.sharedProjectId === project.sharedProjectId
                        }
                        disabled={editingLocked}
                        onPress={() =>
                          setRawState((latest) =>
                            IssueMemoryDrafts.selectSaveTarget(
                              latest,
                              { _tag: "project", sharedProjectId: project.sharedProjectId },
                              link,
                            ),
                          )
                        }
                      />
                    ))}
                    <Chip
                      label={gt`Personal`}
                      selected={state.target._tag === "personal"}
                      disabled={editingLocked}
                      onPress={() =>
                        setRawState((latest) =>
                          IssueMemoryDrafts.selectSaveTarget(latest, { _tag: "personal" }, link),
                        )
                      }
                    />
                  </View>

                  {link.canLinkProject &&
                  state.pendingLinkKey === null &&
                  state.target._tag === "project" &&
                  targetProjectName !== null ? (
                    <View className="flex-row items-center justify-between gap-3 rounded-2xl bg-grouped-card px-4 py-3">
                      <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
                        <T>
                          Also link this project to <Var>{targetProjectName}</Var>
                        </T>
                      </Text>
                      <ThemedSwitch
                        accessibilityLabel={gt`Also link this project to ${{ targetProjectName }}`}
                        value={state.linkProject}
                        disabled={editingLocked}
                        onValueChange={(nextValue) =>
                          setRawState((latest) =>
                            IssueMemoryDrafts.setLinkProjectOption(latest, nextValue, link),
                          )
                        }
                      />
                    </View>
                  ) : null}
                </View>

                {state.items.length === 0 ? (
                  <View className="gap-3">
                    <Text className="py-4 text-sm text-foreground-muted">
                      <T>No durable memories found in this issue.</T>
                    </Text>
                    {pendingReconcile ? (
                      <Button
                        label={state.saving ? gt`Retrying…` : gt`Retry pending save`}
                        tone="primary"
                        fullWidth
                        loading={state.saving}
                        disabled={saveDisabled}
                        onPress={handleSave}
                      />
                    ) : null}
                  </View>
                ) : (
                  <View className="gap-3">
                    {state.items.map((item, index) => (
                      <View key={item.id} className="gap-2 rounded-2xl bg-grouped-card p-3.5">
                        <View className="flex-row items-center justify-between gap-2">
                          <Pressable
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: item.selected }}
                            accessibilityLabel={gt`Select memory ${{ index: index + 1 }}`}
                            disabled={editingLocked}
                            onPress={() =>
                              setRawState((latest) =>
                                IssueMemoryDrafts.toggleDraftSelected(latest, item.id),
                              )
                            }
                            className="flex-row items-center gap-2"
                          >
                            <SymbolView
                              name={item.selected ? "checkmark.circle.fill" : "circle"}
                              size={18}
                              tintColorClassName={
                                item.selected ? "accent-primary" : "accent-icon-muted"
                              }
                            />
                            <Text className="text-xs font-cocode-medium">
                              <T>
                                Memory <Var>{index + 1}</Var>
                              </T>
                            </Text>
                          </Pressable>
                          <Text className="text-2xs text-foreground-muted">
                            {item.certainty === "clear" ? <T>Clear</T> : <T>Uncertain</T>}
                          </Text>
                        </View>
                        <TextInput
                          accessibilityLabel={gt`Memory ${{ index: index + 1 }} statement`}
                          value={item.statement}
                          editable={!editingLocked}
                          multiline
                          onChangeText={(nextText) =>
                            setRawState((latest) =>
                              IssueMemoryDrafts.updateDraftStatement(latest, item.id, nextText),
                            )
                          }
                          className="min-h-14 rounded-xl bg-screen px-3 py-2 text-sm text-foreground"
                        />
                        {item.lastError !== null ? (
                          <Text className="text-xs text-danger-foreground">{item.lastError}</Text>
                        ) : null}
                      </View>
                    ))}
                    <Button
                      label={
                        pendingReconcile
                          ? state.saving
                            ? gt`Retrying…`
                            : gt`Retry pending save`
                          : state.saving
                            ? gt`Saving…`
                            : gt`${plural(
                                { count: selectedCount },
                                {
                                  one: part`Save ${{ count: selectedCount }} memory`,
                                  other: part`Save ${{ count: selectedCount }} memories`,
                                },
                              )}`
                      }
                      tone="primary"
                      fullWidth
                      loading={state.saving}
                      disabled={saveDisabled}
                      onPress={handleSave}
                    />
                  </View>
                )}
              </View>
            ) : null}
          </ScrollView>
        </Sheet>
      ) : null}
    </>
  );

  return {
    available,
    openMemorise: () => startLoad(false),
    sheet,
  };
}
