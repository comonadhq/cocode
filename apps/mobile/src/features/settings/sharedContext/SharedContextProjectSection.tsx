import { useAtomValue } from "@effect/atom-react";
import {
  SharedContextAccountCache,
  SharedContextPage,
  managedRelaySessionAtom,
  type SharedContextAccount,
} from "@cocode/client-runtime/relay";
import type { EnvironmentProject } from "@cocode/client-runtime/state/shell";
import { useNavigation } from "@react-navigation/native";
import { useEffect, useMemo } from "react";
import { View } from "react-native";

import { ListRow } from "../../../components/ui/ListRow";
import { appAtomRegistry } from "../../../state/atom-registry";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { sharedContextAccount } from "../../cloud/sharedContextState";
import { SettingsSection } from "../components/SettingsSection";
import type { SettingsTarget } from "../settings-environment-filter";
import { SharedContextFlowNotice, SharedContextFlowSheet } from "./SharedContextFlowSheet";
import { DetailRow, IntentPill, ToggleSwitch } from "./SharedContextRows";
import {
  MOBILE_LOCK_POLICY,
  overviewOnlyAccountData,
  requestSharedContextFocus,
  sharedContextSessionKey,
} from "./screenState";
import { useSharedContextEnvironments } from "./useSharedContextEnvironments";
import { useSharedContextFlow } from "./useSharedContextFlow";

export function SharedContextProjectSection(props: {
  readonly members: readonly EnvironmentProject[];
  readonly environments: readonly SettingsTarget[];
}) {
  if (!hasCloudPublicConfig() || props.members.length === 0) return null;
  return <ConfiguredSharedContextProjectSection {...props} />;
}

function ConfiguredSharedContextProjectSection(props: {
  readonly members: readonly EnvironmentProject[];
  readonly environments: readonly SettingsTarget[];
}) {
  const navigation = useNavigation();
  const view = useAtomValue(sharedContextAccount.accountAtom);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- revalidates stale overview cache on mount
  useEffect(() => {
    sharedContextAccount.revalidate(appAtomRegistry);
  }, []);

  const openManage = () => {
    const session =
      view.kind === "signed-out" ? appAtomRegistry.get(managedRelaySessionAtom) : view.session;
    requestSharedContextFocus({
      view: "sources",
      section: "projects",
      sessionKey: sharedContextSessionKey(session),
    });
    navigation.navigate("SettingsSharedContext");
  };

  const nonReadyState =
    view.kind === "ready" ? null : SharedContextPage.describeView(view, hasCloudPublicConfig());

  return (
    <SettingsSection title={SharedContextPage.VOCABULARY.sharedContext.term}>
      {view.kind === "ready" ? (
        <ReadyProjectControls
          key={view.sessionKey}
          view={view}
          members={props.members}
          environments={props.environments}
        />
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
      <View className="border-t border-border-subtle">
        <ListRow icon="brain" label={SharedContextPage.LABELS.manage} onPress={openManage} />
      </View>
    </SettingsSection>
  );
}

function ReadyProjectControls(props: {
  readonly view: Extract<
    SharedContextAccount.SharedContextAccountOverview,
    { readonly kind: "ready" }
  >;
  readonly members: readonly EnvironmentProject[];
  readonly environments: readonly SettingsTarget[];
}) {
  const { view } = props;
  const { runner, state, busy } = useSharedContextFlow(view.session);
  const sharedEnvironments = useSharedContextEnvironments();
  const data = useMemo(() => overviewOnlyAccountData(view.overview), [view.overview]);

  return (
    <>
      {props.members.map((member, index) => {
        const controls = SharedContextPage.projectControls({
          account: view,
          environmentId: member.environmentId,
          projectId: member.id,
          environments: sharedEnvironments.access,
          localProjectName: member.title,
        });
        const envLabel =
          props.environments.find((entry) => entry.environmentId === member.environmentId)?.label ??
          sharedEnvironments.access.find((entry) => entry.environmentId === member.environmentId)
            ?.name ??
          "Environment";
        const rowKey = `project-overview:${member.environmentId}:${member.id}`;
        const disabled =
          view.pending ||
          view.refreshing ||
          state.pending ||
          SharedContextAccountCache.flowControlLocked(MOBILE_LOCK_POLICY, busy, rowKey);
        const run = (intent: Parameters<typeof runner.runRow>[1]) =>
          void runner.runRow(rowKey, intent, data);
        const link = view.overview.links.find(
          (item) =>
            item.state === "active" &&
            item.environmentId === member.environmentId &&
            item.localProjectId === member.id,
        );
        const sharedProjectName =
          link === undefined
            ? null
            : (view.overview.sharedProjects.find(
                (project) => project.sharedProjectId === link.sharedProjectId,
              )?.name ?? null);
        const title =
          props.members.length > 1
            ? sharedProjectName === null
              ? envLabel
              : `${envLabel} · ${sharedProjectName}`
            : (sharedProjectName ?? SharedContextPage.VOCABULARY.sharedContext.term);

        return (
          <DetailRow
            key={`${member.environmentId}:${member.id}`}
            separated={index > 0}
            title={title}
            status={controls.status}
            notes={[controls.topic?.label ?? null]}
            accessory={
              controls.capture === null ? null : (
                <ToggleSwitch toggle={controls.capture} disabled={disabled} onIntent={run} />
              )
            }
          >
            {controls.link === null ? null : (
              <IntentPill
                primary
                intent={controls.link.intent}
                name={controls.link.name}
                disabled={disabled}
                onIntent={run}
              />
            )}
            {controls.topic === null ? null : (
              <>
                <IntentPill
                  intent={controls.topic.choose.intent}
                  name={controls.topic.choose.name}
                  disabled={disabled}
                  onIntent={run}
                />
                {controls.topic.clear === null ? null : (
                  <IntentPill
                    intent={controls.topic.clear.intent}
                    name={controls.topic.clear.name}
                    disabled={disabled}
                    onIntent={run}
                  />
                )}
              </>
            )}
            {controls.rename === null ? null : (
              <IntentPill
                intent={controls.rename.intent}
                name={controls.rename.name}
                disabled={disabled}
                onIntent={run}
              />
            )}
            {controls.unlink === null ? null : (
              <IntentPill
                intent={controls.unlink.intent}
                name={controls.unlink.name}
                disabled={disabled}
                onIntent={run}
              />
            )}
          </DetailRow>
        );
      })}
      <SharedContextFlowNotice state={state} runner={runner} inset />
      <SharedContextFlowSheet
        state={state}
        runner={runner}
        data={data}
        session={view.session}
        context={{ projects: sharedEnvironments.projects }}
        environments={sharedEnvironments.access}
      />
    </>
  );
}
