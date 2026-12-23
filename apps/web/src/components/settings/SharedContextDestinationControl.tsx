import { useAtomValue } from "@effect/atom-react";
import {
  SharedContextAccountCache,
  SharedContextPage,
  type SharedContextAccount,
} from "@cocode/client-runtime/relay";
import type { ProjectId } from "@cocode/contracts/baseSchemas";
import type { ExposureTarget } from "@cocode/contracts/sharedContext";
import { Link } from "@tanstack/react-router";
import { type MouseEvent, useRef } from "react";

import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { sharedContextAccount } from "../../cloud/sharedContextState";
import { Switch } from "../ui/switch";
import { SharedContextFlowDialog } from "./sharedContext/SharedContextFlowDialog";
import { useSharedContextEnvironments } from "./sharedContext/useSharedContextEnvironments";
import { useSharedContextFlow } from "./sharedContext/useSharedContextFlow";

type OnManage = (event: MouseEvent<HTMLAnchorElement>) => void;
type ReadyOverview = Extract<
  SharedContextAccount.SharedContextAccountOverview,
  { readonly kind: "ready" }
>;

function PageLink({ onManage }: { readonly onManage: OnManage }) {
  return (
    <Link
      to="/settings/shared-context"
      onClick={onManage}
      className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
    >
      {SharedContextPage.LABELS.manage}
    </Link>
  );
}

export function SharedContextDestinationControl(props: {
  readonly target: ExposureTarget;
  readonly label: string;
  readonly localProjectId: ProjectId | null;
  readonly onManage: OnManage;
}) {
  const view = useAtomValue(sharedContextAccount.accountAtom);
  if (view.kind === "ready") return <Destination key={view.sessionKey} {...props} view={view} />;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm text-muted-foreground">
        {SharedContextPage.describeView(view, hasCloudPublicConfig()).title}
      </p>
      <PageLink onManage={props.onManage} />
    </div>
  );
}

function Destination({
  target,
  label,
  localProjectId,
  onManage,
  view,
}: {
  readonly target: ExposureTarget;
  readonly label: string;
  readonly localProjectId: ProjectId | null;
  readonly onManage: OnManage;
  readonly view: ReadyOverview;
}) {
  const environments = useSharedContextEnvironments();
  const shared = useSharedContextFlow(view.session);
  const sharing = useRef<HTMLElement>(null);
  const row = SharedContextPage.chooseDestinations({
    candidates: [{ target, title: label, localProjectId }],
    environments,
    accountEnvironments: view.overview.environments,
    exposures: view.overview.controls.exposures,
    links: view.overview.links,
    query: "",
    cap: 1,
  }).groups[0]?.options[0];
  if (row === undefined)
    return (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{SharedContextPage.LABELS.notOnAccount}</p>
        <PageLink onManage={onManage} />
      </div>
    );
  const rowKey = `destination:${row.key}`;
  const locked = SharedContextAccountCache.flowControlLocked("initiating-row", shared.busy, rowKey);
  const step = shared.state.step;
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm">{row.status.label}</p>
        <PageLink onManage={onManage} />
      </div>
      <Switch
        ref={sharing}
        checked={row.sharing.checked}
        aria-label={row.sharing.name}
        disabled={locked || shared.state.pending || view.pending || view.refreshing}
        onCheckedChange={() => shared.act(row.sharing.intent, sharing.current, null, rowKey)}
      />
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
          onRun={(intent) => void shared.run(intent, null)}
          onSubmit={(values) => void shared.submit(values)}
          onClose={shared.flow.close}
        />
      )}
    </div>
  );
}
