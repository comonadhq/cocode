import { deadlineStore } from "@cocode/client-runtime/clock";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  SharedContextAccountCache,
  SharedContextPage,
  type SharedContextAccount,
} from "@cocode/client-runtime/relay";
import type { EnvironmentId, ProjectId, ThreadId } from "@cocode/contracts/baseSchemas";
import type { AccountId } from "@cocode/contracts/sharedContext";
import type { SharedContextStatusResult } from "@cocode/contracts/sharedContextRpc";
import { useNavigate } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { useGT } from "gt-react";
import { useContext, useEffect, useRef, useState } from "react";

import { hasCloudPublicConfig } from "../../../cloud/publicConfig";
import { sharedContextAccount, sharedContextLocal } from "../../../cloud/sharedContextState";
import { useNowAfter } from "../../../hooks/useDeadline";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { useQuietThreadShell } from "../../../state/entities";
import { useAtomCommand } from "../../../state/use-atom-command";
import { ThreadDetailsSection } from "../../chat/ThreadDetailsSection";
import { Button } from "../../ui/button";
import { Switch } from "../../ui/switch";
import { SharedContextFlowDialog } from "./SharedContextFlowDialog";
import { StatusBadge } from "./SharedContextSections";
import { requestSharedContextFocus } from "./sharedContextFocus";
import { useSharedContextEnvironments } from "./useSharedContextEnvironments";
import { overviewFlowData, useSharedContextFlow } from "./useSharedContextFlow";

type ReadyOverview = Extract<
  SharedContextAccount.SharedContextAccountOverview,
  { readonly kind: "ready" }
>;

interface ConfirmedCaptureStatus {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly accountId: AccountId;
  readonly bindingId: string | null;
  readonly overviewRevision: number;
  readonly exclusionRevision: number;
  readonly status: SharedContextStatusResult;
}

export function SharedContextThreadControls(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
}) {
  // Mount overview-only accountAtom (never pageAtom) so opening a thread triggers zero list fetches.
  const view = useAtomValue(sharedContextAccount.accountAtom);
  if (!hasCloudPublicConfig() && view.kind === "signed-out") return null;

  return (
    <ThreadDetailsSection
      headingId="thread-details-shared-context-heading"
      title={SharedContextPage.VOCABULARY.sharedContext.term}
    >
      <div className="space-y-2 px-2.5">
        {view.kind === "ready" ? (
          <ReadyThreadControls key={view.sessionKey} {...props} view={view} />
        ) : (
          <InactiveThreadControls view={view} />
        )}
      </div>
    </ThreadDetailsSection>
  );
}

function InactiveThreadControls({
  view,
}: {
  readonly view: Exclude<
    SharedContextAccount.SharedContextAccountOverview,
    { readonly kind: "ready" }
  >;
}) {
  const registry = useContext(RegistryContext);
  const navigate = useNavigate();
  const state = SharedContextPage.describeView(view, hasCloudPublicConfig());
  const sessionKey = view.kind === "signed-out" ? null : view.sessionKey;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-xs text-muted-foreground">{state.title}</p>
      <Button
        size="xs"
        variant="ghost-muted"
        onClick={() => {
          requestSharedContextFocus({ view: "overview", section: "summary", sessionKey }, registry);
          void navigate({ to: "/settings/shared-context", hash: "" });
        }}
      >
        {SharedContextPage.LABELS.manage}
      </Button>
    </div>
  );
}

function ReadyThreadControls({
  environmentId,
  threadId,
  projectId,
  view,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly view: ReadyOverview;
}) {
  const registry = useContext(RegistryContext);
  const navigate = useNavigate();
  const threadShell = useQuietThreadShell({ environmentId, threadId });
  const environments = useSharedContextEnvironments();
  const shared = useSharedContextFlow(view.session);
  const readStatus = useAtomCommand(sharedContextLocal.status, { reportFailure: false });
  const deliveryRef = useRef<HTMLElement>(null);
  const captureRef = useRef<HTMLElement>(null);

  const guestShareExpiresAt = threadShell?.guestShareExpiresAt;
  const parsedDeadline =
    typeof guestShareExpiresAt === "string" ? Date.parse(guestShareExpiresAt) : Number.NaN;
  const deadlineMs = Number.isFinite(parsedDeadline) ? parsedDeadline : null;
  const nowMs = useNowAfter(deadlineMs);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Re-checks guest share expiry on foreground resume after timer throttling or sleep (SCO-S2-GUEST-EXPIRY).
  useEffect(() => {
    if (deadlineMs === null || typeof document === "undefined") return;
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        deadlineStore(deadlineMs).refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [deadlineMs]);

  const exclusion = view.overview.excludedThreads?.find(
    (row) => row.environmentId === environmentId && row.threadId === threadId,
  );
  const envBinding = view.overview.environments.find(
    (item) => item.environmentId === environmentId,
  );
  const envAccess = environments.find((item) => item.environmentId === environmentId);
  const bindingId = envBinding?.bindingId ?? null;
  const shouldConfirmCapture =
    exclusion !== undefined && envBinding?.state === "bound" && envAccess?.connected === true;
  const exclusionRevision = exclusion?.excludedAt ?? null;
  const overviewRevision = view.overview.revision;
  const accountId = view.overview.accountId;

  const [confirmation, setConfirmation] = useState<ConfirmedCaptureStatus | null>(null);
  const runStatus = useStableCallback(readStatus);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Confirms local thread capture stop from the thread's environment when excluded (SCO-S2-CAPTURE-CONFIRMATION).
  useEffect(() => {
    if (!shouldConfirmCapture || exclusionRevision === null) return;
    let cancelled = false;
    void runStatus({
      environmentId,
      input: { projectId, accountId, threadId },
    })
      .then((result) => {
        if (cancelled) return;
        if (result._tag === "Success") {
          setConfirmation({
            environmentId,
            threadId,
            accountId,
            bindingId,
            overviewRevision,
            exclusionRevision,
            status: result.value,
          });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [
    accountId,
    bindingId,
    environmentId,
    exclusionRevision,
    overviewRevision,
    projectId,
    runStatus,
    shouldConfirmCapture,
    threadId,
  ]);

  const matchingConfirmation =
    confirmation !== null &&
    confirmation.environmentId === environmentId &&
    confirmation.threadId === threadId &&
    confirmation.accountId === accountId &&
    confirmation.bindingId === bindingId &&
    confirmation.exclusionRevision === exclusionRevision
      ? confirmation
      : null;

  const thread = {
    environmentId,
    threadId,
    projectId,
    guestShareExpiresAt,
    latestRunId: threadShell?.latestRun?.runId ?? null,
    branch: threadShell?.branch,
  };
  const receiptKey =
    threadShell?.projectId === projectId
      ? SharedContextPage.projectMemoryCheckKey(view.overview, thread, envAccess)
      : null;
  const controls = SharedContextPage.threadControls({
    account: view,
    thread,
    environments,
    status: matchingConfirmation?.status ?? null,
    now: DateTime.makeUnsafe(nowMs),
  });

  const flowData = overviewFlowData(view.overview);
  const deliveryRowKey = `thread-delivery:${environmentId}:${threadId}`;
  const captureRowKey = `thread-capture:${environmentId}:${threadId}`;
  const historyRowKey = `thread-history:${environmentId}:${threadId}`;
  const deliveryLocked =
    SharedContextAccountCache.flowControlLocked("initiating-row", shared.busy, deliveryRowKey) ||
    shared.state.pending ||
    view.pending;
  const captureLocked =
    SharedContextAccountCache.flowControlLocked("initiating-row", shared.busy, captureRowKey) ||
    shared.state.pending ||
    view.pending;
  const historyLocked =
    SharedContextAccountCache.flowControlLocked("initiating-row", shared.busy, historyRowKey) ||
    shared.state.pending ||
    view.pending;

  const step = shared.state.step;

  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusBadge status={controls.status} />
      </div>

      {controls.guestNotice === null ? null : (
        <p role="note" className="text-xs text-muted-foreground">
          {controls.guestNotice}
        </p>
      )}

      {controls.delivery === null ? null : (
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 text-xs text-foreground">
            {SharedContextPage.VOCABULARY.briefDelivery.term}
          </span>
          <Switch
            ref={deliveryRef}
            size="sm"
            checked={controls.delivery.checked}
            aria-label={controls.delivery.name}
            disabled={deliveryLocked}
            onCheckedChange={() => {
              if (controls.delivery !== null) {
                shared.act(controls.delivery.intent, deliveryRef.current, flowData, deliveryRowKey);
              }
            }}
          />
        </div>
      )}

      {receiptKey === null ? null : (
        <ProjectMemoryReceipt
          key={receiptKey}
          check={async () => {
            const status = await readStatus({
              environmentId,
              input: {
                projectId,
                accountId,
                threadId,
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
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 text-xs text-foreground">{controls.capture.name}</span>
            <Switch
              ref={captureRef}
              size="sm"
              checked={controls.capture.checked}
              aria-label={controls.capture.name}
              disabled={captureLocked}
              onCheckedChange={() => {
                if (controls.capture !== null) {
                  shared.act(controls.capture.intent, captureRef.current, flowData, captureRowKey);
                }
              }}
            />
          </div>
          <p className="text-xs text-muted-foreground">{controls.capture.note}</p>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
        {controls.history === null ? null : (
          <Button
            size="xs"
            variant="destructive-outline"
            aria-label={controls.history.name}
            disabled={historyLocked}
            onClick={(event) => {
              if (controls.history !== null) {
                shared.act(controls.history.intent, event.currentTarget, flowData, historyRowKey);
              }
            }}
          >
            {controls.history.intent.label}
          </Button>
        )}
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() => {
            requestSharedContextFocus(
              { ...controls.manage.focus, sessionKey: view.sessionKey },
              registry,
            );
            void navigate({ to: "/settings/shared-context", hash: "" });
          }}
        >
          {controls.manage.label}
        </Button>
      </div>

      {step === null ? null : (
        <SharedContextFlowDialog
          step={step}
          notice={shared.state.notice}
          pending={shared.state.pending}
          origin={shared.origin}
          session={view.session}
          importContext={{ projects: [] }}
          links={view.overview.links}
          environments={environments}
          onRun={(intent) => void shared.run(intent, flowData)}
          onSubmit={(values) => void shared.submit(values)}
          onClose={shared.flow.close}
        />
      )}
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
    <div className="space-y-1.5">
      <Button
        size="xs"
        variant="ghost-muted"
        disabled={pending}
        onClick={() => {
          setReceipt("loading");
          void check().then(setReceipt);
        }}
      >
        {pending ? gt`Checking…` : gt`Check memories sent`}
      </Button>
      {receipt === null || pending ? null : (
        <div role="status" className="space-y-1 text-xs">
          <p className="font-medium">{receipt.label}</p>
          {receipt.statements.map((statement) => (
            <p
              key={statement.key}
              className="whitespace-pre-wrap break-words text-muted-foreground"
            >
              {statement.text}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
