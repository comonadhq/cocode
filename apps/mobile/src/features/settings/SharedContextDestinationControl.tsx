import { useAtomValue } from "@effect/atom-react";
import { SharedContextPage, type SharedContextAccount } from "@cocode/client-runtime/relay";
import type { ProjectId } from "@cocode/contracts";
import type { ExposureTarget } from "@cocode/contracts/sharedContext";

import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { sharedContextAccount } from "../cloud/sharedContextState";
import { SettingsRow } from "./components/SettingsRow";
import {
  SharedContextFlowNotice,
  SharedContextFlowSheet,
} from "./sharedContext/SharedContextFlowSheet";
import { DetailRow, ToggleSwitch } from "./sharedContext/SharedContextRows";
import { useSharedContextEnvironments } from "./sharedContext/useSharedContextEnvironments";
import { useSharedContextFlow } from "./sharedContext/useSharedContextFlow";

export function SharedContextDestinationControl(props: {
  readonly target: ExposureTarget;
  readonly label: string;
  readonly localProjectId: ProjectId | null;
}) {
  const view = useAtomValue(sharedContextAccount.viewAtom);
  const state = SharedContextPage.describeView(view, hasCloudPublicConfig());
  return (
    <>
      {view.kind === "ready" ? (
        <Destination key={view.sessionKey} {...props} view={view} />
      ) : (
        <DetailRow
          live
          title={state.title}
          description={state.kind === "failed" || state.kind === "signed-out" ? state.detail : null}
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
  readonly view: Extract<SharedContextAccount.SharedContextAccountView, { readonly kind: "ready" }>;
}) {
  const { flow, state } = useSharedContextFlow(view.session);
  const environments = useSharedContextEnvironments([]);
  const row = SharedContextPage.chooseDestinations({
    candidates: [{ target, title: label, localProjectId }],
    environments: environments.access,
    accountEnvironments: view.data.overview.environments,
    exposures: view.data.overview.controls.exposures,
    links: view.data.overview.links,
    query: "",
    cap: 1,
  }).groups[0]?.options[0];
  if (row === undefined) return <DetailRow title={SharedContextPage.LABELS.notOnAccount} />;
  return (
    <>
      <DetailRow
        live
        title={row.status.label}
        notes={[row.environment]}
        accessory={
          <ToggleSwitch
            toggle={row.sharing}
            disabled={view.pending || view.refreshing || state.pending}
            onIntent={(intent) => void flow.run(intent, view.data)}
          />
        }
      />
      <SharedContextFlowNotice state={state} flow={flow} inset />
      <SharedContextFlowSheet
        state={state}
        flow={flow}
        data={view.data}
        session={view.session}
        context={{ projects: environments.projects }}
        environments={environments.access}
      />
    </>
  );
}
