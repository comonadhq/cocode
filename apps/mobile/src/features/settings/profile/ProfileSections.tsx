import { endSession, type SignOutReach } from "@cocode/client-runtime/google-sign-in";
import {
  errorDisplayMessage,
  findErrorTraceId,
  resolveMarkedText,
} from "@cocode/client-runtime/errors";
import {
  type AccountIdentity,
  checkedText,
  type ConfirmText,
  deregisterText,
  environmentFacts,
  joinCommand,
  linkText,
  type Listing,
  otherDevicesDoneText,
  phoneAlerts,
  type PhoneRow,
  phonesFooter,
  phoneSystem,
  phoneUpdated,
  presenceNote,
  presenceTone,
  presenceWord,
  PROFILE_LABELS,
  type ProfileLink,
  type RegisteredEnvironment,
  removePhoneText,
  type SharedContextHint,
  sharedContextText,
  signOutFailedText,
  signOutText,
  staleListText,
  type ThisPhone,
} from "@cocode/client-runtime/relay";
import {
  type AtomCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import {
  type ComponentProps,
  type ComponentRef,
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { AccessibilityInfo, useWindowDimensions, View } from "react-native";

import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../../components/EnvironmentMachineSymbol";
import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { IconButton } from "../../../components/ui/IconButton";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { Menu } from "../../../components/ui/Menu";
import { useFormattingLocale } from "../../../i18n/formattingLocale";
import { useNowMinuteMs } from "../../../lib/clock";
import { cn } from "../../../lib/cn";
import { copyTextWithHaptic } from "../../../lib/copyTextWithHaptic";
import { moveAccessibilityFocus } from "../../../lib/moveAccessibilityFocus";
import { useAtomCommand } from "../../../state/use-atom-command";
import {
  deregisterManagedRelayEnvironmentCommand,
  refreshManagedRelayEnvironments,
  refreshManagedRelayPhones,
  removeManagedRelayPhoneCommand,
} from "../../cloud/managedRelayState";
import { useSupabaseAuthClient } from "../../cloud/supabaseAuth";
import { ConnectionStatusDot } from "../../connection/ConnectionStatusDot";
import { SettingsRow } from "../components/SettingsRow";
import { SettingsSection } from "../components/SettingsSection";
import { pushSettingsPage } from "../settings-navigation";
import { DetailRow } from "../sharedContext/SharedContextRows";
import { useRegisterAgain, useSignOut } from "./profilePageState";
import { PHONE_REGISTRATION } from "./useProfileSources";

function useDateLabel() {
  const locale = useFormattingLocale();
  return (iso: string) => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
      ? null
      : new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(date);
  };
}

export function CopyTraceIdButton({ traceId }: { readonly traceId: string }) {
  const m = useMessages();
  return (
    <Button
      label={m(PROFILE_LABELS.page.copyTraceId)}
      onPress={() => copyTextWithHaptic(traceId, { target: "connection-trace-id" })}
    />
  );
}

export function IdentityRow({ identity }: { readonly identity: AccountIdentity }) {
  const m = useMessages();
  const { fontScale } = useWindowDimensions();
  const stacked = fontScale >= 1.5;
  const details = [
    ...(identity.name === null || identity.email === null ? [] : [identity.email]),
    ...(identity.signsInWithGoogle ? [m(PROFILE_LABELS.identity.signsInWithGoogle)] : []),
  ];
  return (
    <View className={cn("gap-4 px-2", !stacked && "flex-row items-center")}>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className="size-[56px] items-center justify-center rounded-full bg-grouped-card"
      >
        {identity.initials === null ? (
          <SymbolView
            name="person.crop.circle"
            size={28}
            tintColorClassName="accent-foreground-muted"
            type="monochrome"
          />
        ) : (
          <Text
            allowFontScaling={false}
            textRole="headline"
            className="font-cocode-medium text-foreground-muted"
          >
            {identity.initials}
          </Text>
        )}
      </View>
      <View className={cn("min-w-0", !stacked && "flex-1")}>
        <Text selectable textRole="title" className="font-cocode-bold">
          {identity.name ?? identity.email ?? m(PROFILE_LABELS.identity.signedIn)}
        </Text>
        {details.map((detail) => (
          <Text key={detail} selectable textRole="footnote" className="text-foreground-muted">
            {detail}
          </Text>
        ))}
      </View>
    </View>
  );
}

export function NoteRow(props: { readonly text: string; readonly busy?: boolean }) {
  return (
    <View
      accessible
      accessibilityState={{ busy: Boolean(props.busy) }}
      className="min-h-14 justify-center px-4 py-3"
    >
      <Text textRole="footnote" className="text-foreground-muted">
        {props.text}
      </Text>
    </View>
  );
}

function StaleListRow(props: {
  readonly text: string;
  readonly live: boolean;
  readonly retrying: boolean;
  readonly onRetry: () => void;
}) {
  const m = useMessages();
  const announce = useEffectEvent(() => AccessibilityInfo.announceForAccessibility(props.text));
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- announces the failed refresh to VoiceOver once, not each minute that its age changes
  useEffect(() => {
    if (props.live) announce();
  }, [props.live]);
  return (
    <DetailRow title={props.text}>
      <Button
        label={m(PROFILE_LABELS.page.retry)}
        loading={props.retrying}
        onPress={props.onRetry}
      />
    </DetailRow>
  );
}

interface ListingProblemProps {
  readonly listing: Listing<unknown>;
  readonly now: number;
  readonly offline: boolean;
  readonly visible: boolean;
  readonly onRetry: () => void;
}

export function ListingProblem({ listing, now, offline, visible, onRetry }: ListingProblemProps) {
  const m = useMessages();
  if (listing.kind === "failed") {
    return (
      <DetailRow live={visible} title={resolveMarkedText(listing.failure.text, m)}>
        <Button
          label={m(PROFILE_LABELS.page.retry)}
          loading={listing.retrying}
          disabled={offline}
          onPress={onRetry}
        />
        {listing.failure.traceId === null ? null : (
          <CopyTraceIdButton traceId={listing.failure.traceId} />
        )}
      </DetailRow>
    );
  }
  return listing.kind === "loaded" && listing.refresh.kind === "failed" ? (
    <StaleListRow
      text={staleListText(listing.loadedAt, now, m)}
      live={visible}
      retrying={listing.refresh.retrying}
      onRetry={onRetry}
    />
  ) : null;
}

function ListingRows<Row>({
  loadingText,
  children,
  ...problem
}: ListingProblemProps & {
  readonly listing: Listing<Row>;
  readonly loadingText: string;
  readonly children: (rows: ReadonlyArray<Row>) => ReactNode;
}) {
  const { listing } = problem;
  switch (listing.kind) {
    case "loading":
      return <NoteRow busy text={loadingText} />;
    case "failed":
      return <ListingProblem {...problem} />;
    case "loaded":
      return (
        <>
          <ListingProblem {...problem} />
          {children(listing.rows)}
        </>
      );
    default: {
      const unhandled: never = listing;
      return unhandled;
    }
  }
}

function useRemoval<Input>({
  command,
  failed,
  section,
}: {
  readonly command: AtomCommand<Input, unknown, unknown>;
  readonly failed: string;
  readonly section: RefObject<ComponentRef<typeof View> | null>;
}) {
  const gt = useGT();
  const m = useMessages();
  const remove = useAtomCommand(command);
  const [leavingId, setLeavingId] = useState<string | null>(null);

  const run = async (id: string, input: Input) => {
    setLeavingId(id);
    const result = await remove(input);
    setLeavingId(null);
    if (result._tag === "Success") {
      moveAccessibilityFocus(section);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    const traceId = findErrorTraceId(error);
    Dialog.alert(
      m(failed),
      errorDisplayMessage(error, m) ?? m(PROFILE_LABELS.page.tryLater),
      traceId === null
        ? undefined
        : [
            {
              text: m(PROFILE_LABELS.page.copyTraceId),
              onPress: () => copyTextWithHaptic(traceId, { target: "connection-trace-id" }),
            },
            { text: gt`OK`, style: "cancel" },
          ],
    );
  };

  const ask = (id: string, input: Input, { title, body, confirm }: ConfirmText) =>
    void Dialog.confirm({
      title,
      message: body.join("\n\n"),
      confirmText: confirm,
      destructive: true,
      onConfirm: () => void run(id, input),
    });

  return { leavingId, ask };
}

function RemovalMenu({
  accessibilityLabel,
  title,
  busy,
  disabled,
  onPress,
}: {
  readonly accessibilityLabel: string;
  readonly title: string;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <View
      pointerEvents={disabled ? "none" : "auto"}
      className="-my-[3px] -mr-[13px] min-h-[44px] min-w-[44px] items-center justify-center"
    >
      {busy ? (
        <AppActivityIndicator colorClassName="accent-icon-muted" />
      ) : (
        <Menu
          actions={[
            {
              id: "remove",
              title,
              image: "trash",
              attributes: { destructive: true, disabled },
            },
          ]}
          isAnchoredToRight
          onPressAction={onPress}
        >
          <IconButton
            accessibilityLabel={accessibilityLabel}
            icon="ellipsis"
            disabled={disabled}
            tintColorClassName="accent-icon-muted"
          />
        </Menu>
      )}
    </View>
  );
}

const DOT_STATES = { up: "connected", down: "offline" } as const;

function MachineMark({ row }: { readonly row: RegisteredEnvironment }) {
  const tone = presenceTone(row.presence);
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <SymbolView
        name={ENVIRONMENT_MACHINE_SYMBOLS[row.machine]}
        size={22}
        tintColorClassName="accent-icon"
        type="monochrome"
      />
      {tone === "quiet" ? null : (
        <View className="absolute -right-[4.5px] -bottom-[4.5px] size-[12px] items-center justify-center rounded-full bg-grouped-card">
          <ConnectionStatusDot state={DOT_STATES[tone]} pulse={false} size={8} />
        </View>
      )}
    </View>
  );
}

function EnvironmentItem({
  row,
  busy,
  disabled,
  onDeregister,
}: {
  readonly row: RegisteredEnvironment;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly onDeregister: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const formatDate = useDateLabel();
  const word = presenceWord(row.presence, m);
  const facts = environmentFacts(row, formatDate, m);
  const note = presenceNote(row.presence, m);
  const deregister = m(PROFILE_LABELS.environments.deregister);
  return (
    <View
      accessible
      accessibilityLabel={[row.name, word, facts, note].filter(Boolean).join(", ")}
      accessibilityState={{ busy }}
      accessibilityActions={busy || disabled ? [] : [{ name: "deregister", label: deregister }]}
      onAccessibilityAction={onDeregister}
    >
      <ListRowLayout
        leading={<MachineMark row={row} />}
        label={row.name}
        description={facts}
        detail={word}
        accessory={
          <RemovalMenu
            accessibilityLabel={gt`Actions for ${{ environment: row.name }}`}
            title={deregister}
            busy={busy}
            disabled={disabled}
            onPress={onDeregister}
          />
        }
      />
      {note === null ? null : (
        <Text textRole="footnote" className="-mt-2 pr-4 pb-3 pl-13 text-foreground-muted">
          {note}
        </Text>
      )}
    </View>
  );
}

function NoEnvironments({ email }: { readonly email: string | null }) {
  const m = useMessages();
  const command = joinCommand(email);
  return (
    <View className="gap-1 p-4">
      <Text textRole="body">{m(PROFILE_LABELS.environments.empty)}</Text>
      <Text textRole="footnote" className="text-foreground-muted">
        {m(PROFILE_LABELS.environments.runCommand)}
      </Text>
      <Text selectable textRole="footnote" className="mt-2 font-mono">
        {command}
      </Text>
      <View className="mt-3">
        <Button
          label={m(PROFILE_LABELS.page.copy)}
          accessibilityHint={command}
          onPress={() => copyTextWithHaptic(command, { target: "connect-command" })}
        />
      </View>
    </View>
  );
}

interface ListSectionProps<Row> {
  readonly listing: Listing<Row>;
  readonly offline: boolean;
  readonly visible: boolean;
}

export function EnvironmentsSection({
  ref,
  listing,
  offline,
  visible,
  identity,
}: ListSectionProps<RegisteredEnvironment> & {
  readonly ref: RefObject<ComponentRef<typeof View> | null>;
  readonly identity: AccountIdentity;
}) {
  const m = useMessages();
  const now = useNowMinuteMs(visible);
  const { leavingId, ask } = useRemoval({
    command: deregisterManagedRelayEnvironmentCommand,
    failed: PROFILE_LABELS.environments.deregisterFailed,
    section: ref,
  });

  return (
    <View ref={ref} collapsable={false}>
      <SettingsSection
        title={m(PROFILE_LABELS.environments.title)}
        footer={
          listing.kind === "loaded" ? (checkedText(listing.rows, now, m) ?? undefined) : undefined
        }
      >
        <ListingRows
          listing={listing}
          loadingText={m(PROFILE_LABELS.environments.loading)}
          now={now}
          offline={offline}
          visible={visible}
          onRetry={refreshManagedRelayEnvironments}
        >
          {(rows) =>
            rows.length === 0 ? (
              <NoEnvironments email={identity.email} />
            ) : (
              rows.map((row) => (
                <EnvironmentItem
                  key={row.environmentId}
                  row={row}
                  busy={leavingId === row.environmentId}
                  disabled={offline || leavingId !== null}
                  onDeregister={() =>
                    ask(
                      row.environmentId,
                      { accountId: identity.userId, environmentId: row.environmentId },
                      deregisterText(row, m),
                    )
                  }
                />
              ))
            )
          }
        </ListingRows>
      </SettingsSection>
    </View>
  );
}

function RegisterThisPhone(props: {
  readonly thisPhone: ThisPhone;
  readonly offline: boolean;
  readonly visible: boolean;
}) {
  const m = useMessages();
  const { attempt, registerAgain } = useRegisterAgain(PHONE_REGISTRATION);
  if (props.thisPhone === "quiet" || props.thisPhone === "listed") return null;
  const registering = props.thisPhone === "registering" || attempt === "running";
  const labels = PROFILE_LABELS.phones;
  const problem = attempt === "failed" ? labels.registerFailed : labels.notRegistered;
  return (
    <DetailRow live={props.visible} title={m(registering ? labels.registering : problem)}>
      <Button
        label={m(labels.registerAgain)}
        loading={registering}
        disabled={props.offline}
        onPress={() => void registerAgain()}
      />
    </DetailRow>
  );
}

function PhoneItem({
  phone,
  busy,
  disabled,
  onRemove,
}: {
  readonly phone: PhoneRow;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const formatDate = useDateLabel();
  const { liveActivitiesOn, liveActivitiesOff, thisPhone } = PROFILE_LABELS.phones;
  const alerts = phoneAlerts(phone, m);
  const liveActivities = m(phone.liveActivities ? liveActivitiesOn : liveActivitiesOff);
  const remove = m(PROFILE_LABELS.phones.remove);
  const content = {
    icon: "iphone",
    label: phone.name,
    description: [
      phoneSystem(phone),
      ...(phone.alerts.kind === "on"
        ? [alerts, liveActivities]
        : [`${alerts} · ${liveActivities}`]),
      phoneUpdated(phone, formatDate, m),
    ].join("\n"),
  } satisfies ComponentProps<typeof ListRowLayout>;
  return phone.isThisPhone ? (
    <ListRow
      {...content}
      detail={m(thisPhone)}
      onPress={() => pushSettingsPage(navigation, "SettingsNotifications")}
    />
  ) : (
    <View
      accessible
      accessibilityLabel={[content.label, content.description].join(", ")}
      accessibilityState={{ busy }}
      accessibilityActions={busy || disabled ? [] : [{ name: "remove", label: remove }]}
      onAccessibilityAction={onRemove}
    >
      <ListRowLayout
        {...content}
        accessory={
          <RemovalMenu
            accessibilityLabel={gt`Actions for ${{ phone: phone.name }}`}
            title={remove}
            busy={busy}
            disabled={disabled}
            onPress={onRemove}
          />
        }
      />
    </View>
  );
}

export function PhonesSection({
  listing,
  offline,
  visible,
  identity,
  thisPhone,
}: ListSectionProps<PhoneRow> & {
  readonly identity: AccountIdentity;
  readonly thisPhone: ThisPhone;
}) {
  const m = useMessages();
  const now = useNowMinuteMs(visible);
  const section = useRef<ComponentRef<typeof View>>(null);
  const { leavingId, ask } = useRemoval({
    command: removeManagedRelayPhoneCommand,
    failed: PROFILE_LABELS.phones.removeFailed,
    section,
  });
  return (
    <View ref={section} collapsable={false}>
      <SettingsSection
        title={m(PROFILE_LABELS.phones.title)}
        footer={phonesFooter("phone", m)
          .map(({ text }) => text)
          .join("")}
      >
        <ListingRows
          listing={listing}
          loadingText={m(PROFILE_LABELS.phones.loading)}
          now={now}
          offline={offline}
          visible={visible}
          onRetry={refreshManagedRelayPhones}
        >
          {(rows) => (
            <>
              <RegisterThisPhone thisPhone={thisPhone} offline={offline} visible={visible} />
              {rows.map((phone) => (
                <PhoneItem
                  key={phone.deviceId}
                  phone={phone}
                  busy={leavingId === phone.deviceId}
                  disabled={offline || leavingId !== null}
                  onRemove={() =>
                    ask(
                      phone.deviceId,
                      { accountId: identity.userId, deviceId: phone.deviceId },
                      removePhoneText(phone, m),
                    )
                  }
                />
              ))}
              {rows.length === 0 && thisPhone === "quiet" ? (
                <NoteRow text={m(PROFILE_LABELS.phones.empty)} />
              ) : null}
            </>
          )}
        </ListingRows>
      </SettingsSection>
    </View>
  );
}

const LINK_TARGETS = {
  environments: { icon: "desktopcomputer", target: "SettingsEnvironments" },
  access: { icon: "person.2", target: "SettingsAccess" },
  "shared-context": { icon: "brain", target: "SettingsSharedContext" },
  usage: { icon: "chart.bar.xaxis", target: "SettingsUsage" },
} as const satisfies Record<
  ProfileLink,
  Pick<ComponentProps<typeof SettingsRow>, "icon" | "target">
>;

function RelatedRow(props: { readonly link: ProfileLink; readonly value?: string | null }) {
  const m = useMessages();
  const { label, detail } = linkText(props.link, "phone", m);
  const value = props.value ?? detail ?? undefined;
  return (
    <SettingsRow
      {...LINK_TARGETS[props.link]}
      label={label}
      valuePosition={detail === null ? "trailing" : "below"}
      value={value}
    />
  );
}

export function RelatedSettingsSection(props: { readonly sharedContext: SharedContextHint }) {
  const m = useMessages();
  return (
    <SettingsSection title={m(PROFILE_LABELS.links.title)}>
      <RelatedRow link="environments" />
      <RelatedRow link="access" />
      <RelatedRow link="shared-context" value={sharedContextText(props.sharedContext, m)} />
      <RelatedRow link="usage" />
    </SettingsSection>
  );
}

export function SignOutSection() {
  const m = useMessages();
  const client = useSupabaseAuthClient();
  const { thisDevice, otherDevices } = PROFILE_LABELS.signOut;
  const otherDevicesDone = otherDevicesDoneText("phone", m);
  const { step, ask } = useSignOut({
    confirm: (reach, onConfirm) => {
      const { title, body, confirm } = signOutText(reach, "phone", m);
      void Dialog.confirm({
        title,
        message: body.join("\n\n"),
        confirmText: confirm,
        destructive: true,
        onConfirm,
      });
    },
    signOut: async (reach) => {
      if (client === null) return { kind: "failed", reason: "other" };
      const result = await endSession(client, reach);
      if (reach === "other-devices" && result.kind === "done") {
        AccessibilityInfo.announceForAccessibility(otherDevicesDone);
      }
      return result;
    },
  });
  const running = step.kind === "running" ? step.reach : null;
  const settled = step.kind === "settled" ? step : null;
  const rowState = (reach: SignOutReach) => ({
    loading: running === reach,
    disabled: running !== null,
    onPress: () => ask(reach),
  });
  return (
    <SettingsSection
      problem={
        settled?.result.kind === "failed"
          ? signOutFailedText(settled.reach, settled.result, m)
          : undefined
      }
      footer={
        settled?.reach === "other-devices" && settled.result.kind === "done"
          ? otherDevicesDone
          : undefined
      }
    >
      <ListActionRow tone="danger" label={m(thisDevice)} {...rowState("this-device")} />
      <ListActionRow label={m(otherDevices)} {...rowState("other-devices")} />
    </SettingsSection>
  );
}
