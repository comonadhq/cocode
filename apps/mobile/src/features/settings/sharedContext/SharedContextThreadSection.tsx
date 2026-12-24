import { useAtomValue } from "@effect/atom-react";
import {
  SharedContextAccountCache,
  SharedContextPage,
  type SharedContextAccount,
} from "@cocode/client-runtime/relay";
import type { EnvironmentId, ThreadId } from "@cocode/contracts/baseSchemas";
import type { AccountId } from "@cocode/contracts/sharedContext";
import type { SharedContextStatusResult } from "@cocode/contracts/sharedContextRpc";
import { useGT } from "gt-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { ControlPill } from "../../../components/ui/ControlPill";
import { ListRow } from "../../../components/ui/ListRow";
import { Notice } from "../../../components/ui/Notice";
import { appAtomRegistry } from "../../../state/atom-registry";
import { useAtomCommand } from "../../../state/use-atom-command";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { sharedContextAccount, sharedContextLocal } from "../../cloud/sharedContextState";
import { SharedContextFlowNotice, SharedContextFlowSheet } from "./SharedContextFlowSheet";
import { DetailRow, ToggleSwitch } from "./SharedContextRows";
import { guestShareEvaluationNow, useGuestShareExpiry } from "./guestShareExpiry";
import {
  MOBILE_LOCK_POLICY,
  overviewOnlyAccountData,
  sharedContextSessionKey,
} from "./screenState";
import { useSharedContextEnvironments } from "./useSharedContextEnvironments";
import { useSharedContextFlow } from "./useSharedContextFlow";

interface CapturedThreadStatus {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly accountId: AccountId;
  readonly bindingId: string | null;
  readonly status: SharedContextStatusResult;
}

export function SharedContextThreadSection(props: {
  readonly thread: SharedContextPage.ThreadTarget;
  readonly onManageSharedContext: (focus: SharedContextPage.SectionFocus) => void;
}) {
  if (!hasCloudPublicConfig()) return null;
  return <ConfiguredSharedContextThreadSection {...props} />;
}

function ConfiguredSharedContextThreadSection(props: {
  readonly thread: SharedContextPage.ThreadTarget;
  readonly onManageSharedContext: (focus: SharedContextPage.SectionFocus) => void;
}) {
  const view = useAtomValue(sharedContextAccount.accountAtom);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- revalidates stale overview cache on mount
  useEffect(() => {
    sharedContextAccount.revalidate(appAtomRegistry);
  }, []);

  if (view.kind === "signed-out") return null;

  return (
    <View>
      <Text className="px-5 pb-2 pt-7 text-sm font-cocode-medium text-foreground-muted">
        {SharedContextPage.VOCABULARY.sharedContext.term}
      </Text>
      <View className="mx-4 overflow-hidden rounded-2xl bg-grouped-card">
        {view.kind === "ready" ? (
          <ReadyThreadControls
            key={`${view.sessionKey}:${props.thread.environmentId}:${props.thread.threadId}`}
            view={view}
            thread={props.thread}
            onManageSharedContext={props.onManageSharedContext}
          />
        ) : (
          <InactiveThreadControls
            view={view}
            thread={props.thread}
            onManageSharedContext={props.onManageSharedContext}
          />
        )}
      </View>
    </View>
  );
}

function InactiveThreadControls(props: {
  readonly view: Exclude<
    SharedContextAccount.SharedContextAccountOverview,
    { readonly kind: "ready" | "signed-out" }
  >;
  readonly thread: SharedContextPage.ThreadTarget;
  readonly onManageSharedContext: (focus: SharedContextPage.SectionFocus) => void;
}) {
  const { deadlineMs, expired } = useGuestShareExpiry(props.thread.guestShareExpiresAt);
  const now = guestShareEvaluationNow(deadlineMs, expired);
  const controls = SharedContextPage.threadControls({
    account: props.view,
    thread: props.thread,
    environments: [],
    status: null,
    now,
  });
  return (
    <>
      <DetailRow title={controls.status.label} status={controls.status} />
      {controls.guestNotice === null ? null : (
        <View className="border-t border-border-subtle px-4 py-3">
          <Notice message={controls.guestNotice} icon="person.2" />
        </View>
      )}
      <View className="border-t border-border-subtle">
        <ListRow
          icon="brain"
          label={controls.manage.label}
          onPress={() =>
            props.onManageSharedContext({
              ...controls.manage.focus,
              sessionKey: sharedContextSessionKey(props.view.session),
            })
          }
        />
      </View>
    </>
  );
}

function ReadyThreadControls(props: {
  readonly view: Extract<
    SharedContextAccount.SharedContextAccountOverview,
    { readonly kind: "ready" }
  >;
  readonly thread: SharedContextPage.ThreadTarget;
  readonly onManageSharedContext: (focus: SharedContextPage.SectionFocus) => void;
}) {
  const { view, thread } = props;
  const gt = useGT();
  const { runner, state, busy } = useSharedContextFlow(view.session);
  const environments = useSharedContextEnvironments();
  const queryStatus = useAtomCommand(sharedContextLocal.status, { reportFailure: false });
  const data = useMemo(() => overviewOnlyAccountData(view.overview), [view.overview]);
  const { deadlineMs, expired } = useGuestShareExpiry(thread.guestShareExpiresAt);
  const now = guestShareEvaluationNow(deadlineMs, expired);

  const exclusion = view.overview.excludedThreads?.find(
    (row) => row.environmentId === thread.environmentId && row.threadId === thread.threadId,
  );
  const envBinding = view.overview.environments.find(
    (item) => item.environmentId === thread.environmentId,
  );
  const currentBindingId = envBinding?.bindingId ?? null;
  const envAccess = environments.access.find((item) => item.environmentId === thread.environmentId);
  const receiptKey = SharedContextPage.projectMemoryCheckKey(view.overview, thread, envAccess);
  const canConfirmLocal =
    exclusion !== undefined &&
    envBinding?.state === "bound" &&
    envAccess?.connected === true &&
    envAccess.canWriteSettings;

  const [confirmResult, setConfirmResult] = useState<{
    readonly key: string;
    readonly captured: CapturedThreadStatus | null;
  } | null>(null);
  const [checkNonce, setCheckNonce] = useState(0);
  const statusSeqRef = useRef(0);

  const excludedAt = exclusion?.excludedAt ?? null;
  const accountId = view.overview.accountId;
  const overviewRevision = view.overview.revision;
  const confirmKey =
    canConfirmLocal && excludedAt !== null
      ? `${thread.environmentId}:${thread.threadId}:${accountId}:${currentBindingId ?? ""}:${excludedAt}:${overviewRevision}:${checkNonce}`
      : null;
  const checkingCapture = confirmKey !== null && confirmResult?.key !== confirmKey;

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- queries local environment confirmation when a thread is excluded from capture
  useEffect(() => {
    if (confirmKey === null) return;
    const seq = ++statusSeqRef.current;
    let active = true;
    void queryStatus({
      environmentId: thread.environmentId,
      input: {
        projectId: thread.projectId,
        accountId,
        threadId: thread.threadId,
      },
    }).then((result) => {
      if (!active || seq !== statusSeqRef.current) return;
      setConfirmResult({
        key: confirmKey,
        captured:
          result._tag === "Success"
            ? {
                environmentId: thread.environmentId,
                threadId: thread.threadId,
                accountId,
                bindingId: currentBindingId,
                status: result.value,
              }
            : null,
      });
    });
    return () => {
      active = false;
    };
  }, [
    accountId,
    confirmKey,
    currentBindingId,
    queryStatus,
    thread.environmentId,
    thread.projectId,
    thread.threadId,
  ]);

  const capturedStatus =
    confirmKey !== null && confirmResult?.key === confirmKey ? confirmResult.captured : null;
  const matchedStatus =
    capturedStatus !== null &&
    capturedStatus.environmentId === thread.environmentId &&
    capturedStatus.threadId === thread.threadId &&
    capturedStatus.accountId === accountId &&
    capturedStatus.bindingId === currentBindingId
      ? capturedStatus
      : null;

  const controls = SharedContextPage.threadControls({
    account: view,
    thread,
    environments: environments.access,
    status: matchedStatus?.status ?? null,
    now,
  });

  const baseKey = `thread:${thread.environmentId}:${thread.threadId}`;
  const deliveryRowKey = `${baseKey}:delivery`;
  const captureRowKey = `${baseKey}:capture`;
  const historyRowKey = `${baseKey}:history`;

  const rowDisabled = (rowKey: string) =>
    view.pending ||
    view.refreshing ||
    state.pending ||
    SharedContextAccountCache.flowControlLocked(MOBILE_LOCK_POLICY, busy, rowKey);

  return (
    <>
      <DetailRow title={gt`Status`} status={controls.status} />
      {controls.guestNotice === null ? null : (
        <View className="border-t border-border-subtle px-4 py-3">
          <Notice message={controls.guestNotice} icon="person.2" />
        </View>
      )}
      {controls.delivery === null ? null : (
        <DetailRow
          separated
          title={SharedContextPage.VOCABULARY.briefDelivery.term}
          description={SharedContextPage.VOCABULARY.briefDelivery.explainer}
          accessory={
            <ToggleSwitch
              toggle={controls.delivery}
              disabled={rowDisabled(deliveryRowKey)}
              onIntent={(intent) => void runner.runRow(deliveryRowKey, intent, data)}
            />
          }
        />
      )}
      {receiptKey === null ? null : (
        <ProjectMemoryReceipt
          key={receiptKey}
          check={async () => {
            const status = await queryStatus({
              environmentId: thread.environmentId,
              input: {
                projectId: thread.projectId,
                accountId,
                threadId: thread.threadId,
                memoryRunId: thread.latestRunId ?? undefined,
              },
            });
            return SharedContextPage.projectMemoryDelivery(
              view.overview,
              thread,
              status._tag === "Success" ? status.value : null,
            );
          }}
        />
      )}
      {controls.capture === null ? null : (
        <DetailRow
          separated
          title={controls.capture.name}
          description={controls.capture.note}
          accessory={
            <ToggleSwitch
              toggle={controls.capture}
              disabled={rowDisabled(captureRowKey)}
              onIntent={(intent) => void runner.runRow(captureRowKey, intent, data)}
            />
          }
        >
          {controls.capture.state.kind === "off" &&
          controls.capture.state.local === "unconfirmed" &&
          canConfirmLocal ? (
            <ControlPill
              variant="pill"
              label={checkingCapture ? SharedContextPage.LABELS.checking : gt`Check environment`}
              disabled={checkingCapture}
              onPress={() => setCheckNonce((value) => value + 1)}
            />
          ) : null}
        </DetailRow>
      )}
      {controls.history === null ? null : (
        <DetailRow separated title={controls.history.intent.label}>
          <Button
            label={controls.history.intent.label}
            accessibilityLabel={controls.history.name}
            tone="danger"
            disabled={rowDisabled(historyRowKey)}
            onPress={() => {
              if (controls.history !== null) {
                void runner.runRow(historyRowKey, controls.history.intent, data);
              }
            }}
          />
        </DetailRow>
      )}
      <View className="border-t border-border-subtle">
        <ListRow
          icon="brain"
          label={controls.manage.label}
          onPress={() =>
            props.onManageSharedContext({
              ...controls.manage.focus,
              sessionKey: sharedContextSessionKey(view.session),
            })
          }
        />
      </View>
      <SharedContextFlowNotice state={state} runner={runner} inset />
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

function ProjectMemoryReceipt({
  check,
}: {
  readonly check: () => Promise<SharedContextPage.ProjectMemoryReceipt>;
}) {
  const gt = useGT();
  const [receipt, setReceipt] = useState<SharedContextPage.ProjectMemoryReceipt | "loading" | null>(
    null,
  );
  const pending = receipt === "loading";
  return (
    <DetailRow
      separated
      title={receipt === null || pending ? gt`Project memories` : receipt.label}
      accessory={
        <ControlPill
          variant="pill"
          label={pending ? SharedContextPage.LABELS.checking : gt`Check memories sent`}
          disabled={pending}
          onPress={() => {
            setReceipt("loading");
            void check().then(setReceipt);
          }}
        />
      }
    >
      {receipt === null || pending
        ? null
        : receipt.statements.map((statement) => (
            <Text key={statement.key} className="text-sm text-foreground-muted">
              {statement.text}
            </Text>
          ))}
    </DetailRow>
  );
}
