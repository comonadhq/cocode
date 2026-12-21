import { useAtomValue } from "@effect/atom-react";
import {
  SharedContextAccountCache,
  SharedContextPage,
  type SharedContextAccount,
  type SharedContextFlow,
} from "@cocode/client-runtime/relay";
import type { DeletionScope } from "@cocode/contracts/sharedContext";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import * as Dialog from "../../../components/ui/Dialog";
import { Button } from "../../../components/ui/Button";
import { Sheet } from "../../../components/ui/Sheet";
import { sharedContextAccount } from "../../cloud/sharedContextState";
import { SettingsSection } from "../components/SettingsSection";
import { DetailRow } from "./SharedContextRows";
import { SharedContextFlowSheet, SharedContextFlowToast } from "./SharedContextFlowSheet";
import {
  clearGlobalSharedContextRequest,
  deleteScopeIntent,
  readGlobalSharedContextRequest,
  subscribeGlobalSharedContextRequest,
  type GlobalSharedContextRequest,
} from "./globalFlow";
import { MOBILE_LOCK_POLICY, overviewOnlyAccountData } from "./screenState";
import { useSharedContextEnvironments } from "./useSharedContextEnvironments";
import { useSharedContextFlow } from "./useSharedContextFlow";

export function SharedContextGlobalFlowHost() {
  const request = useSyncExternalStore(
    subscribeGlobalSharedContextRequest,
    readGlobalSharedContextRequest,
    readGlobalSharedContextRequest,
  );
  if (request === null) return null;
  return (
    <ActiveGlobalFlowGate
      key={request.id}
      request={request}
      onDone={() => clearGlobalSharedContextRequest(request.id)}
    />
  );
}

function ActiveGlobalFlowGate(props: {
  readonly request: GlobalSharedContextRequest;
  readonly onDone: () => void;
}) {
  const view = useAtomValue(sharedContextAccount.accountAtom);
  const gt = useGT();
  const { request, onDone } = props;
  const mismatch =
    view.kind !== "loading" &&
    (view.kind !== "ready" || view.session.accountId !== request.accountId);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- dismisses a queued flow if the account signed out, changed, or is unavailable
  useEffect(() => {
    if (!mismatch) return;
    if (
      request.kind === "intent" &&
      request.intent.kind === "remember" &&
      (view.kind === "disabled" || view.kind === "failed")
    ) {
      Dialog.alert(
        view.kind === "disabled"
          ? gt`Turn on shared context in Settings to save a memory.`
          : view.message,
      );
    }
    onDone();
  }, [mismatch, onDone, request, view, gt]);
  if (view.kind !== "ready" || view.session.accountId !== request.accountId) return null;
  return <ActiveGlobalFlow key={view.sessionKey} request={request} view={view} onDone={onDone} />;
}

function scopeKey(scope: DeletionScope): string {
  switch (scope._tag) {
    case "thread-history":
      return `thread:${scope.environmentId}:${scope.threadId}`;
    case "shared-project":
      return `project:${scope.sharedProjectId}`;
    case "account-archive":
      return "account-archive";
    case "record":
      return `record:${scope.recordId}`;
    case "source-units":
      return `source-units:${scope.sourceUnitIds.join(",")}`;
    default: {
      const unhandled: never = scope;
      return unhandled;
    }
  }
}

function ActiveGlobalFlow(props: {
  readonly request: GlobalSharedContextRequest;
  readonly view: Extract<
    SharedContextAccount.SharedContextAccountOverview,
    { readonly kind: "ready" }
  >;
  readonly onDone: () => void;
}) {
  const { request, view, onDone } = props;
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const { runner, state, busy } = useSharedContextFlow(view.session);
  const environments = useSharedContextEnvironments();
  const data = useMemo(() => overviewOnlyAccountData(view.overview), [view.overview]);
  const [settled, setSettled] = useState(false);
  const startedRef = useRef(false);

  const singleIntent: {
    readonly rowKey: string;
    readonly intent: SharedContextFlow.Intent;
  } | null =
    request.kind === "intent"
      ? { rowKey: request.rowKey, intent: request.intent }
      : request.scopes.length === 1
        ? {
            rowKey: `local-delete:${scopeKey(request.scopes[0]!)}`,
            intent: deleteScopeIntent(request.scopes[0]!, m),
          }
        : null;

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- starts a one-shot global flow request once its overview session is ready and any other account mutation finishes
  useEffect(() => {
    if (singleIntent === null || startedRef.current) return;
    if (
      SharedContextAccountCache.flowControlLocked(MOBILE_LOCK_POLICY, busy, singleIntent.rowKey)
    ) {
      return;
    }
    startedRef.current = true;
    void runner.runRow(singleIntent.rowKey, singleIntent.intent, data).finally(() => {
      setSettled(true);
    });
  }, [busy, data, runner, singleIntent]);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- unmounts the global flow host once a single-intent flow settles with no open sheet or toast
  useEffect(() => {
    if (singleIntent === null || !settled) return;
    if (!state.pending && state.step === null && state.notice === null) {
      onDone();
    }
  }, [onDone, settled, singleIntent, state.notice, state.pending, state.step]);

  const active = runner.getActiveRow();
  const busyText = active === null ? null : SharedContextPage.busyLabel(active.intent);

  return (
    <>
      {request.kind === "delete-history" && request.scopes.length > 1 && state.step === null ? (
        <Sheet title={gt`Delete shared history`} onClose={onDone} dismissDisabled={state.pending}>
          <ScrollView
            className="flex-1 bg-sheet-solid"
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="gap-4 p-5"
            contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
          >
            <SettingsSection
              footer={gt`Choose a shared project to review a fresh deletion preview. Cancelling changes nothing.`}
            >
              {request.scopes.map((scope, index) => {
                const key = scopeKey(scope);
                const rowKey = `local-delete:${key}`;
                const title =
                  scope._tag === "shared-project"
                    ? (view.overview.sharedProjects.find(
                        (project) => project.sharedProjectId === scope.sharedProjectId,
                      )?.name ?? gt`Shared project`)
                    : gt`Thread shared history`;
                const locked = SharedContextAccountCache.flowControlLocked(
                  MOBILE_LOCK_POLICY,
                  busy,
                  rowKey,
                );
                return (
                  <DetailRow key={key} separated={index > 0} title={title}>
                    <Button
                      label={gt`Review deletion`}
                      tone="danger"
                      disabled={state.pending || locked}
                      onPress={() => void runner.runRow(rowKey, deleteScopeIntent(scope, m), data)}
                    />
                  </DetailRow>
                );
              })}
            </SettingsSection>
          </ScrollView>
        </Sheet>
      ) : null}
      <SharedContextFlowToast state={state} runner={runner} busy={busyText} />
      <SharedContextFlowSheet
        state={state}
        runner={runner}
        data={data}
        session={view.session}
        context={{ projects: environments.projects }}
        environments={environments.access}
      />
    </>
  );
}
