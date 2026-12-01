import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  SharedContextAccountCache,
  SharedContextPage,
  type SharedContextAccount,
} from "@cocode/client-runtime/relay";
import { useNavigate } from "@tanstack/react-router";
import { useContext, useRef } from "react";

import { hasCloudPublicConfig } from "../../../cloud/publicConfig";
import { sharedContextAccount } from "../../../cloud/sharedContextState";
import type { SidebarProjectGroupMember } from "../../../sidebarProjectGrouping";
import { Button } from "../../ui/button";
import { Switch } from "../../ui/switch";
import { SettingsSection } from "../settingsLayout";
import { SharedContextFlowDialog } from "./SharedContextFlowDialog";
import { SharedContextRow } from "./SharedContextRow";
import { StatusBadge } from "./SharedContextSections";
import { requestSharedContextFocus } from "./sharedContextFocus";
import { useSharedContextEnvironments } from "./useSharedContextEnvironments";
import { overviewFlowData, useSharedContextFlow } from "./useSharedContextFlow";

type ReadyOverview = Extract<
  SharedContextAccount.SharedContextAccountOverview,
  { readonly kind: "ready" }
>;

export function SharedContextProjectSection({
  members,
}: {
  readonly members: ReadonlyArray<SidebarProjectGroupMember>;
}) {
  const registry = useContext(RegistryContext);
  const navigate = useNavigate();
  // Mount overview-only accountAtom (never pageAtom) so project settings trigger zero list fetches.
  const view = useAtomValue(sharedContextAccount.accountAtom);

  if (!hasCloudPublicConfig() && view.kind === "signed-out") return null;

  const sessionKey = view.kind === "signed-out" ? null : view.sessionKey;
  const openManage = () => {
    requestSharedContextFocus({ view: "sources", section: "projects", sessionKey }, registry);
    void navigate({ to: "/settings/shared-context", hash: "" });
  };

  return (
    <SettingsSection
      title={SharedContextPage.VOCABULARY.sharedContext.term}
      headerAction={
        <Button size="xs" variant="ghost-muted" onClick={openManage}>
          {SharedContextPage.LABELS.manage}
        </Button>
      }
    >
      {view.kind === "ready" ? (
        <ReadyProjectMembers key={view.sessionKey} members={members} view={view} />
      ) : (
        <SharedContextRow
          title={SharedContextPage.describeView(view, hasCloudPublicConfig()).title}
          description={SharedContextPage.VOCABULARY.sharedContext.explainer}
        />
      )}
    </SettingsSection>
  );
}

function ReadyProjectMembers({
  members,
  view,
}: {
  readonly members: ReadonlyArray<SidebarProjectGroupMember>;
  readonly view: ReadyOverview;
}) {
  const environments = useSharedContextEnvironments();
  const shared = useSharedContextFlow(view.session);
  const flowData = overviewFlowData(view.overview);
  const step = shared.state.step;

  return (
    <>
      {members.map((member) => (
        <ProjectMemberRow
          key={member.physicalProjectKey}
          member={member}
          showEnvironment={members.length > 1}
          view={view}
          environments={environments}
          flowData={flowData}
          shared={shared}
        />
      ))}
      {step === null ? null : (
        <SharedContextFlowDialog
          step={step}
          notice={shared.state.notice}
          pending={shared.state.pending}
          origin={shared.origin}
          session={view.session}
          importContext={{
            projects: members.map((member) => ({
              environmentId: member.environmentId,
              localProjectId: member.id,
              name: member.title,
              path: member.workspaceRoot,
            })),
          }}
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

function ProjectMemberRow({
  member,
  showEnvironment,
  view,
  environments,
  flowData,
  shared,
}: {
  readonly member: SidebarProjectGroupMember;
  readonly showEnvironment: boolean;
  readonly view: ReadyOverview;
  readonly environments: ReturnType<typeof useSharedContextEnvironments>;
  readonly flowData: SharedContextAccount.SharedContextAccountData;
  readonly shared: ReturnType<typeof useSharedContextFlow>;
}) {
  const captureRef = useRef<HTMLElement>(null);
  const controls = SharedContextPage.projectControls({
    account: view,
    environmentId: member.environmentId,
    projectId: member.id,
    environments,
    localProjectName: member.title,
  });
  const rowKey = `project-settings:${member.environmentId}:${member.id}`;
  const locked =
    SharedContextAccountCache.flowControlLocked("initiating-row", shared.busy, rowKey) ||
    shared.state.pending ||
    view.pending;

  const title = showEnvironment
    ? `${member.environmentLabel ?? member.environmentId} · ${member.title}`
    : member.title;
  const description = [member.workspaceRoot, controls.topic?.label ?? null]
    .filter((part): part is string => part !== null && part.length > 0)
    .join(" · ");

  return (
    <SharedContextRow
      title={
        <span className="flex flex-wrap items-center gap-1.5">
          {title}
          <StatusBadge status={controls.status} />
        </span>
      }
      description={description}
      control={
        <div className="flex flex-wrap items-center gap-1.5">
          {controls.link === null ? null : (
            <Button
              size="xs"
              variant="outline"
              aria-label={controls.link.name}
              disabled={locked}
              onClick={(event) => {
                if (controls.link !== null) {
                  shared.act(controls.link.intent, event.currentTarget, flowData, rowKey);
                }
              }}
            >
              {controls.link.intent.label}
            </Button>
          )}
          {controls.capture === null ? null : (
            <Switch
              ref={captureRef}
              size="sm"
              checked={controls.capture.checked}
              aria-label={controls.capture.name}
              disabled={locked}
              onCheckedChange={() => {
                if (controls.capture !== null) {
                  shared.act(controls.capture.intent, captureRef.current, flowData, rowKey);
                }
              }}
            />
          )}
          {controls.topic === null ? null : (
            <Button
              size="xs"
              variant="outline"
              aria-label={controls.topic.choose.name}
              disabled={locked}
              onClick={(event) => {
                if (controls.topic !== null) {
                  shared.act(controls.topic.choose.intent, event.currentTarget, flowData, rowKey);
                }
              }}
            >
              {controls.topic.choose.intent.label}
            </Button>
          )}
          {controls.topic?.clear == null ? null : (
            <Button
              size="xs"
              variant="ghost-muted"
              aria-label={controls.topic.clear.name}
              disabled={locked}
              onClick={(event) => {
                if (controls.topic?.clear != null) {
                  shared.act(controls.topic.clear.intent, event.currentTarget, flowData, rowKey);
                }
              }}
            >
              {controls.topic.clear.intent.label}
            </Button>
          )}
          {controls.rename === null ? null : (
            <Button
              size="xs"
              variant="ghost-muted"
              aria-label={controls.rename.name}
              disabled={locked}
              onClick={(event) => {
                if (controls.rename !== null) {
                  shared.act(controls.rename.intent, event.currentTarget, flowData, rowKey);
                }
              }}
            >
              {controls.rename.intent.label}
            </Button>
          )}
          {controls.unlink === null ? null : (
            <Button
              size="xs"
              variant="ghost-muted"
              aria-label={controls.unlink.name}
              disabled={locked}
              onClick={(event) => {
                if (controls.unlink !== null) {
                  shared.act(controls.unlink.intent, event.currentTarget, flowData, rowKey);
                }
              }}
            >
              {controls.unlink.intent.label}
            </Button>
          )}
        </div>
      }
    />
  );
}
