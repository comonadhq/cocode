import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  SharedContextAccountCache,
  SharedContextPage,
  type SharedContextAccount,
  type SharedContextFlow,
} from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { type GT, T, useGT } from "gt-react";
import { useContext } from "react";

import { sharedContextAccount } from "../../../cloud/sharedContextState";
import { useClientSettings } from "../../../hooks/useSettings";
import { useProjects } from "../../../state/entities";
import { formatUpcomingTimestamp } from "../../../timestampFormat";
import { Button } from "../../ui/button";
import { SharedContextFlowDialog } from "./SharedContextFlowDialog";
import { StatusBadge } from "./SharedContextSections";
import { requestSharedContextFocus } from "./sharedContextFocus";
import { useSharedContextEnvironments } from "./useSharedContextEnvironments";
import {
  latestCachedCheckForEnvironment,
  overviewFlowData,
  useSharedContextFlow,
} from "./useSharedContextFlow";

type ReadyOverview = Extract<
  SharedContextAccount.SharedContextAccountOverview,
  { readonly kind: "ready" }
>;

function syncDetail(
  sync: SharedContextPage.EnvironmentSync,
  check: SharedContextAccountCache.CachedCheck | null,
  formatTime: (at: DateTime.Utc) => string,
  gt: GT,
): string | null {
  if (check?.outcome.kind === "failed") return check.outcome.message;
  switch (sync.kind) {
    case "unknown":
      return null;
    case "current":
      return sync.source === "check"
        ? `${SharedContextPage.LABELS.checked(formatTime(sync.checkedAt))}.`
        : gt`As of ${{ time: formatTime(sync.asOf) }}.`;
    case "behind":
      return sync.source === "check"
        ? gt`Behind your account. ${{ checked: SharedContextPage.LABELS.checked(formatTime(sync.checkedAt)) }}.`
        : gt`Behind your account as of ${{ time: formatTime(sync.asOf) }}.`;
    case "held":
      return gt`Sync held. ${{ checked: SharedContextPage.LABELS.checked(formatTime(sync.checkedAt)) }}.`;
    case "unreachable":
      return gt`Cannot reach account. ${{ checked: SharedContextPage.LABELS.checked(formatTime(sync.checkedAt)) }}.`;
    default: {
      const unhandled: never = sync;
      return unhandled;
    }
  }
}

export function SharedContextEnvironmentSummary({
  environmentId,
  environmentName,
  connected,
  hideWhenUnlinked = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentName: string;
  readonly connected: boolean;
  readonly hideWhenUnlinked?: boolean;
}) {
  // Mount overview-only accountAtom + checksAtom (never pageAtom) so Connections triggers zero list fetches.
  const view = useAtomValue(sharedContextAccount.accountAtom);
  if (view.kind !== "ready") return null;
  if (
    hideWhenUnlinked &&
    !view.overview.environments.some((binding) => binding.environmentId === environmentId)
  ) {
    return null;
  }
  return (
    <ReadyEnvironmentSummary
      key={view.sessionKey}
      environmentId={environmentId}
      environmentName={environmentName}
      connected={connected}
      view={view}
    />
  );
}

function ReadyEnvironmentSummary({
  environmentId,
  environmentName,
  connected,
  view,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentName: string;
  readonly connected: boolean;
  readonly view: ReadyOverview;
}) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const navigate = useNavigate();
  const environments = useSharedContextEnvironments();
  const localProjects = useProjects();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const shared = useSharedContextFlow(view.session);

  const access: SharedContextFlow.EnvironmentAccess = environments.find(
    (item) => item.environmentId === environmentId,
  ) ?? {
    environmentId,
    name: environmentName,
    connected,
    canWriteSettings: false,
    canReadFiles: false,
  };
  const cachedCheck = latestCachedCheckForEnvironment(
    view.overview,
    view.partition,
    shared.checks,
    environmentId,
  );
  const controls = SharedContextPage.environmentControls({
    account: view,
    environment: access,
    check: cachedCheck,
  });

  const checkProjectId =
    localProjects.find((project) => project.environmentId === environmentId)?.id ??
    view.overview.links.find((link) => link.environmentId === environmentId)?.localProjectId ??
    null;
  const isChecking = shared.checking.has(environmentId);
  const rowKey = `environment-summary:${environmentId}`;
  const locked =
    SharedContextAccountCache.flowControlLocked("initiating-row", shared.busy, rowKey) ||
    shared.state.pending ||
    view.pending;
  const canCheck = access.connected && access.canWriteSettings && checkProjectId !== null;
  const formatTime = (at: DateTime.Utc) =>
    formatUpcomingTimestamp(DateTime.formatIso(at), timestampFormat);
  const detail = syncDetail(controls.sync, controls.check, formatTime, gt);
  const flowData = overviewFlowData(view.overview);
  const step = shared.state.step;

  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2">
      <div className="min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="font-medium text-foreground">
            {SharedContextPage.VOCABULARY.sharedContext.term}
          </span>
          <StatusBadge status={controls.status} />
        </div>
        {isChecking ? (
          <p className="text-xs text-muted-foreground">{SharedContextPage.LABELS.checking}</p>
        ) : detail === null ? null : (
          <p className="text-xs text-muted-foreground">{detail}</p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {controls.clearHeld === null ? null : (
          <Button
            size="xs"
            variant="destructive-outline"
            aria-label={controls.clearHeld.name}
            disabled={locked || !access.connected || !access.canWriteSettings}
            onClick={(event) => {
              if (controls.clearHeld !== null) {
                shared.act(controls.clearHeld.intent, event.currentTarget, flowData, rowKey);
              }
            }}
          >
            {controls.clearHeld.intent.label}
          </Button>
        )}
        <Button
          size="xs"
          variant="outline"
          aria-label={gt`Check ${{ name: access.name }}`}
          aria-busy={isChecking}
          disabled={locked || isChecking || !canCheck}
          onClick={(event) => {
            if (checkProjectId === null) return;
            void shared.check(
              "environment",
              [
                {
                  environmentId,
                  name: access.name,
                  projectId: checkProjectId,
                  accountId: view.overview.accountId,
                },
              ],
              event.currentTarget,
            );
          }}
        >
          <T>Check</T>
        </Button>
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() => {
            requestSharedContextFocus(
              { view: "devices", section: "environments", sessionKey: view.sessionKey },
              registry,
            );
            void navigate({ to: "/settings/shared-context", hash: "" });
          }}
        >
          {SharedContextPage.LABELS.manage}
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
    </div>
  );
}
