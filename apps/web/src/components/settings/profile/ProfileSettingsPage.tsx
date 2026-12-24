import {
  type ConnectView,
  connectText,
  describeProfile,
  pageText,
  PROFILE_LABELS,
  type ProfileView,
} from "@cocode/client-runtime/relay";
import { useMessages } from "gt-react";
import { CircleUserIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { requestSignInDialog, useAuth } from "../../../auth/AuthProvider";
import { retryCloudAccountActivation } from "../../../cloud/managedAuth";
import { refreshManagedRelayAccountLists } from "../../../cloud/managedRelayState";
import { relayEnvironmentDiscovery } from "../../../state/relay";
import { useAtomCommand } from "../../../state/use-atom-command";
import { CoCodeConnectHostRequests } from "../../cloud/HostRequests";
import { Button } from "../../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../ui/empty";
import { Spinner } from "../../ui/spinner";
import { SettingsGroup } from "../SettingsGroup";
import { SettingsPageContainer, SettingsSection } from "../settingsLayout";
import { useFocusFallback } from "../sharedContext/useFocusFallback";
import { ProblemRow, ProfileRow, RetryButton } from "./ProfileRow";
import {
  EnvironmentsSection,
  IdentityRow,
  OfflineNote,
  PhonesSection,
  RelatedSettingsSection,
  SECTION_IDS,
  SignOutSection,
} from "./ProfileSections";
import { useProfileSources } from "./useProfileSources";

type SignedInView = Extract<ProfileView, { readonly kind: "signed-in" }>;
type PageView = Exclude<ProfileView, SignedInView>;

export function ProfileSettingsPage() {
  return (
    <SettingsPageContainer>
      <ProfileContent />
    </SettingsPageContainer>
  );
}

function ProfileContent() {
  const sources = useProfileSources();
  const focusFallback = useFocusFallback(SECTION_IDS.profile);
  const view = describeProfile(sources);
  return (
    <div className="contents" {...focusFallback}>
      {view.kind === "signed-in" ? (
        <SignedInProfile
          key={view.identity.userId}
          view={view}
          refreshing={
            sources.environments.waiting || sources.phones.waiting || sources.discovery.refreshing
          }
        />
      ) : (
        <PageState view={view} />
      )}
    </div>
  );
}

function PageState({ view }: { readonly view: PageView }) {
  const m = useMessages();
  const title = m(PROFILE_LABELS.page.title);
  const text = pageText(view, m);
  return (
    <SettingsSection
      id={SECTION_IDS.profile}
      aria-label={title}
      title={title}
      hideTitle
      variant="plain"
    >
      <Empty>
        <EmptyHeader role="status" aria-busy={view.kind === "checking"}>
          <EmptyMedia variant="icon">
            <CircleUserIcon />
          </EmptyMedia>
          <EmptyTitle>{text.title}</EmptyTitle>
          <EmptyDescription>{text.detail}</EmptyDescription>
        </EmptyHeader>
        <PageAction view={view} />
      </Empty>
    </SettingsSection>
  );
}

function PageAction({ view }: { readonly view: PageView }): ReactNode {
  const m = useMessages();
  const { recheck } = useAuth();
  const [rechecking, setRechecking] = useState(false);
  switch (view.kind) {
    case "unavailable":
    case "checking":
      return null;
    case "unconfirmed":
      return (
        <EmptyContent>
          <RetryButton
            size="sm"
            busy={rechecking}
            onRetry={() => {
              setRechecking(true);
              void recheck().then(() => setRechecking(false));
            }}
          />
        </EmptyContent>
      );
    case "signed-out":
      return (
        <EmptyContent>
          <Button size="sm" onClick={requestSignInDialog}>
            {m(PROFILE_LABELS.page.signIn)}
          </Button>
        </EmptyContent>
      );
    default: {
      const unhandled: never = view;
      return unhandled;
    }
  }
}

function SignedInProfile({
  view,
  refreshing,
}: {
  readonly view: SignedInView;
  readonly refreshing: boolean;
}) {
  const m = useMessages();
  const { identity, connect, sharedContext } = view;
  const title = m(PROFILE_LABELS.page.title);
  return (
    <>
      <SettingsSection
        id={SECTION_IDS.profile}
        aria-label={title}
        title={title}
        hideTitle
        variant="plain"
      >
        <div className="space-y-6">
          <IdentityRow identity={identity} />
          <AccountState connect={connect} accountId={identity.userId} refreshing={refreshing} />
        </div>
      </SettingsSection>
      {connect.kind === "open" ? (
        <AccountLists view={view} connect={connect} refreshing={refreshing} />
      ) : null}
      {connect.kind === "open" || connect.kind === "refused" ? (
        <RelatedSettingsSection sharedContext={sharedContext} />
      ) : null}
      <SignOutSection connect={connect} />
    </>
  );
}

function AccountState({
  connect,
  accountId,
  refreshing,
}: {
  readonly connect: ConnectView;
  readonly accountId: string;
  readonly refreshing: boolean;
}): ReactNode {
  const m = useMessages();
  switch (connect.kind) {
    case "open":
      return connect.deviceOffline ? <OfflineNote /> : null;
    case "preparing":
      return (
        <SettingsGroup role="status" aria-busy>
          <ProfileRow icon={<Spinner />} title={connectText(connect, m).title} />
        </SettingsGroup>
      );
    case "not-prepared":
      return (
        <SettingsGroup>
          <ProblemRow
            {...connectText(connect, m)}
            busy={false}
            onRetry={retryCloudAccountActivation}
          />
        </SettingsGroup>
      );
    case "refused":
      return (
        <SettingsGroup>
          <ProblemRow
            {...connectText(connect, m)}
            traceId={connect.traceId}
            busy={refreshing}
            onRetry={() =>
              refreshManagedRelayAccountLists(accountId, ["requests", "environments", "phones"])
            }
          />
        </SettingsGroup>
      );
    default: {
      const unhandled: never = connect;
      return unhandled;
    }
  }
}

function AccountLists({
  view,
  connect,
  refreshing,
}: {
  readonly view: SignedInView;
  readonly connect: Extract<ConnectView, { readonly kind: "open" }>;
  readonly refreshing: boolean;
}) {
  const { identity } = view;
  const checkStatus = useAtomCommand(relayEnvironmentDiscovery.refresh);
  return (
    <>
      <CoCodeConnectHostRequests requests={connect.requests} offline={connect.deviceOffline} />
      <EnvironmentsSection
        identity={identity}
        view={connect}
        refreshing={refreshing}
        onRefresh={() => {
          refreshManagedRelayAccountLists(identity.userId, ["requests", "environments", "phones"]);
          void checkStatus();
        }}
        onRetry={() => refreshManagedRelayAccountLists(identity.userId, ["environments"])}
      />
      <PhonesSection
        view={connect}
        onRetry={() => refreshManagedRelayAccountLists(identity.userId, ["phones"])}
      />
    </>
  );
}
