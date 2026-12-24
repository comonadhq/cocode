import {
  type AccountIdentity,
  connectText,
  type ConnectView,
  describeProfile,
  pageText,
  PROFILE_LABELS,
  type ProfileView,
  type SharedContextHint,
  type TitledText,
} from "@cocode/client-runtime/relay";
import { useIsFocused } from "@react-navigation/native";
import { useMessages } from "gt-react-native";
import { type ComponentRef, type ReactNode, use, useRef, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../../../components/ui/Button";
import { EmptyState } from "../../../components/ui/EmptyState";
import { Notice } from "../../../components/ui/Notice";
import { RefreshControl } from "../../../components/ui/RefreshControl";
import { ScreenScrollView } from "../../../components/ui/ScreenScrollView";
import { moveAccessibilityFocus } from "../../../lib/moveAccessibilityFocus";
import { NativeWorkspaceTabActivityContext } from "../../../native/v5-workspace-context";
import { relayEnvironmentDiscovery } from "../../../state/relay";
import { useAtomCommand } from "../../../state/use-atom-command";
import { cloudAccountService } from "../../cloud/cloudAccountService";
import { HostRequestsSection } from "../../cloud/HostRequestsSection";
import { refreshManagedRelayLists } from "../../cloud/managedRelayState";
import { useAuth } from "../../cloud/supabaseAuth";
import { openSignIn } from "../../layout/account-presentation";
import { SettingsScreen } from "../components/SettingsScreen";
import { SettingsSection } from "../components/SettingsSection";
import { isPageVisible } from "./profilePageState";
import {
  CopyTraceIdButton,
  EnvironmentsSection,
  IdentityRow,
  NoteRow,
  PhonesSection,
  RelatedSettingsSection,
  SignOutSection,
} from "./ProfileSections";
import { useProfileSources } from "./useProfileSources";

export function SettingsProfileRouteScreen() {
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const visible = isPageVisible(useIsFocused(), use(NativeWorkspaceTabActivityContext));
  const [wasOpened, setWasOpened] = useState(visible);
  if (visible && !wasOpened) setWasOpened(true);
  const sources = useProfileSources({ read: wasOpened });
  const view = describeProfile(sources);
  const refreshDiscovery = useAtomCommand(
    relayEnvironmentDiscovery.refresh,
    "relay environment refresh",
  );
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    refreshManagedRelayLists();
    await refreshDiscovery();
    setRefreshing(false);
  };
  const canRefresh =
    view.kind === "signed-in" && view.connect.kind === "open" && !view.connect.deviceOffline;
  return (
    <SettingsScreen
      title={m(PROFILE_LABELS.page.title)}
      refresh={
        canRefresh
          ? {
              accessibilityLabel: m(PROFILE_LABELS.page.refresh),
              disabled: refreshing,
              onPress: () => void refresh(),
            }
          : undefined
      }
    >
      <ScreenScrollView
        alwaysBounceVertical
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        refreshControl={
          canRefresh ? (
            <RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />
          ) : undefined
        }
      >
        {view.kind === "signed-in" ? (
          <View key={view.identity.userId} className="gap-6">
            <IdentityRow identity={view.identity} />
            <ConnectSections
              connect={view.connect}
              identity={view.identity}
              sharedContext={view.sharedContext}
              visible={visible}
              readingEnvironments={sources.environments.waiting}
            />
            <SignOutSection />
          </View>
        ) : (
          <PageState view={view} />
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function StateCard(props: { readonly text: TitledText; readonly children?: ReactNode }) {
  return (
    <EmptyState title={props.text.title} detail={props.text.detail ?? ""} action={props.children} />
  );
}

function PageState({
  view,
}: {
  readonly view: Exclude<ProfileView, { readonly kind: "signed-in" }>;
}) {
  const m = useMessages();
  const text = pageText(view, m);
  switch (view.kind) {
    case "unavailable":
    case "checking":
      return <StateCard text={text} />;
    case "unconfirmed":
      return (
        <StateCard text={text}>
          <RecheckButton />
        </StateCard>
      );
    case "signed-out":
      return (
        <StateCard text={text}>
          <Button tone="primary" label={m(PROFILE_LABELS.page.signIn)} onPress={openSignIn} />
        </StateCard>
      );
    default: {
      const unhandled: never = view;
      return unhandled;
    }
  }
}

function RecheckButton() {
  const m = useMessages();
  const { recheck } = useAuth({ treatPendingAsSignedOut: false });
  const [checking, setChecking] = useState(false);
  const run = async () => {
    setChecking(true);
    await recheck();
    setChecking(false);
  };
  return (
    <Button
      tone="primary"
      label={m(PROFILE_LABELS.page.retry)}
      loading={checking}
      onPress={() => void run()}
    />
  );
}

function ConnectSections({
  connect,
  identity,
  sharedContext,
  visible,
  readingEnvironments,
}: {
  readonly connect: ConnectView;
  readonly identity: AccountIdentity;
  readonly sharedContext: SharedContextHint;
  readonly visible: boolean;
  readonly readingEnvironments: boolean;
}) {
  const m = useMessages();
  const environmentsSection = useRef<ComponentRef<typeof View>>(null);
  switch (connect.kind) {
    case "preparing":
      return (
        <SettingsSection>
          <NoteRow busy text={connectText(connect, m).title} />
        </SettingsSection>
      );
    case "not-prepared":
      return (
        <StateCard text={connectText(connect, m)}>
          <Button
            tone="primary"
            label={m(PROFILE_LABELS.page.retry)}
            onPress={cloudAccountService.retry}
          />
        </StateCard>
      );
    case "refused":
      return (
        <>
          <StateCard text={connectText(connect, m)}>
            <View className="flex-row flex-wrap gap-2">
              <Button
                tone="primary"
                label={m(PROFILE_LABELS.page.retry)}
                loading={readingEnvironments}
                onPress={refreshManagedRelayLists}
              />
              {connect.traceId === null ? null : <CopyTraceIdButton traceId={connect.traceId} />}
            </View>
          </StateCard>
          <RelatedSettingsSection sharedContext={sharedContext} />
        </>
      );
    case "open": {
      const offline = connect.deviceOffline;
      return (
        <>
          {offline ? (
            <Notice live={visible} icon="wifi.slash" message={m(PROFILE_LABELS.page.offline)} />
          ) : null}
          {connect.requests.kind === "loading" ? null : (
            <HostRequestsSection
              requests={connect.requests}
              visible={visible}
              offline={offline}
              onEmptied={() => moveAccessibilityFocus(environmentsSection)}
            />
          )}
          <EnvironmentsSection
            ref={environmentsSection}
            listing={connect.environments}
            identity={identity}
            offline={offline}
            visible={visible}
          />
          <PhonesSection
            listing={connect.phones}
            identity={identity}
            thisPhone={connect.thisPhone}
            offline={offline}
            visible={visible}
          />
          <RelatedSettingsSection sharedContext={sharedContext} />
        </>
      );
    }
    default: {
      const unhandled: never = connect;
      return unhandled;
    }
  }
}
