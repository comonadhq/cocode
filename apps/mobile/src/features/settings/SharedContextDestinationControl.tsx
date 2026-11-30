import { useAtomValue } from "@effect/atom-react";
import {
  SharedContextAccountCache,
  SharedContextPage,
  type SharedContextAccount,
} from "@cocode/client-runtime/relay";
import type { ProjectId } from "@cocode/contracts";
import type { ExposureTarget } from "@cocode/contracts/sharedContext";
import { useEffect, useMemo } from "react";

import { appAtomRegistry } from "../../state/atom-registry";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { sharedContextAccount } from "../cloud/sharedContextState";
import { SettingsRow } from "./components/SettingsRow";
import {
  SharedContextFlowNotice,
  SharedContextFlowSheet,
} from "./sharedContext/SharedContextFlowSheet";
import { DetailRow, ToggleSwitch } from "./sharedContext/SharedContextRows";
import { MOBILE_LOCK_POLICY, overviewOnlyAccountData } from "./sharedContext/screenState";
import { useSharedContextEnvironments } from "./sharedContext/useSharedContextEnvironments";
import { useSharedContextFlow } from "./sharedContext/useSharedContextFlow";

export function SharedContextDestinationControl(props: {
  readonly target: ExposureTarget;
  readonly label: string;
  readonly localProjectId: ProjectId | null;
}) {
  const view = useAtomValue(sharedContextAccount.accountAtom);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- revalidates stale overview cache on mount
  useEffect(() => {
    sharedContextAccount.revalidate(appAtomRegistry);
  }, []);
  const nonReadyState =
    view.kind === "ready" ? null : SharedContextPage.describeView(view, hasCloudPublicConfig());
  return (
    <>
      {view.kind === "ready" ? (
        <Destination key={view.sessionKey} {...props} view={view} />
      ) : nonReadyState === null ? null : (
        <DetailRow
          live
          title={nonReadyState.title}
          description={
            nonReadyState.kind === "failed" || nonReadyState.kind === "signed-out"
              ? nonReadyState.detail
              : null
          }
        />
      )}
      <SettingsRow
        icon="brain"
        label={SharedContextPage.LABELS.manage}
        target="SettingsSharedContext"
      />
    </>
  );
}

function Destination({
  target,
  label,
  localProjectId,
  view,
}: {
  readonly target: ExposureTarget;
  readonly label: string;
  readonly localProjectId: ProjectId | null;
  readonly view: Extract<
    SharedContextAccount.SharedContextAccountOverview,
    { readonly kind: "ready" }
  >;
}) {
  const { runner, state, busy } = useSharedContextFlow(view.session);
  const environments = useSharedContextEnvironments();
  const data = useMemo(() => overviewOnlyAccountData(view.overview), [view.overview]);
  const row = SharedContextPage.chooseDestinations({
    candidates: [{ target, title: label, localProjectId }],
    environments: environments.access,
    accountEnvironments: view.overview.environments,
    exposures: view.overview.controls.exposures,
    links: view.overview.links,
    query: "",
    cap: 1,
  }).groups[0]?.options[0];
  if (row === undefined) return <DetailRow title={SharedContextPage.LABELS.notOnAccount} />;
  const rowKey = `destinations:${row.key}`;
  const locked = SharedContextAccountCache.flowControlLocked(MOBILE_LOCK_POLICY, busy, rowKey);
  return (
    <>
      <DetailRow
        live
        title={row.status.label}
        notes={[row.environment]}
        accessory={
          <ToggleSwitch
            toggle={row.sharing}
            disabled={view.pending || view.refreshing || state.pending || locked}
            onIntent={(intent) => void runner.runRow(rowKey, intent, data)}
          />
        }
      />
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
