import {
  type AccountIdentity,
  checkedText,
  type ConnectView,
  deregisterText,
  environmentFacts,
  environmentsNote,
  joinCommand,
  type Listing,
  linkText,
  otherDevicesDoneText,
  phoneAlerts,
  type PhoneRow,
  phonesFooter,
  phoneSystem,
  presenceNote,
  presenceTone,
  presenceWord,
  PROFILE_LABELS,
  type ProfileClient,
  type ProfileLink,
  type RegisteredEnvironment,
  removePhoneText,
  type SharedContextHint,
  sharedContextText,
  signOutFailedText,
  signOutText,
  staleListText,
  type TextPart,
} from "@cocode/client-runtime/relay";
import { findErrorTraceId, thrownErrorMessage } from "@cocode/client-runtime/errors";
import type { SignOutReach, SignOutResult } from "@cocode/client-runtime/google-sign-in";
import {
  type AtomCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import { Link } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  ChevronRightIcon,
  ServerIcon,
  SmartphoneIcon,
  UserRoundIcon,
  WifiOffIcon,
} from "lucide-react";
import { Fragment, type ReactNode, useState } from "react";

import { useAuth } from "../../../auth/AuthProvider";
import { connectCliAuthRoutesEnabled } from "../../../cloud/connectCliAuth";
import {
  deregisterManagedRelayEnvironmentCommand,
  removeManagedRelayPhoneCommand,
} from "../../../cloud/managedRelayState";
import { relayFailureReason } from "../../../cloud/relayFailureReason";
import { isElectron } from "../../../env";
import { useNowMinute } from "../../../hooks/useNowMinute";
import { useClientSettings } from "../../../hooks/useSettings";
import { useFormattingLocale } from "../../../i18n/I18nProvider";
import { cn } from "../../../lib/utils";
import { useAtomCommand } from "../../../state/use-atom-command";
import { ConnectionStatusDot } from "../../ConnectionStatusDot";
import { EnvironmentMachineIcon } from "../../EnvironmentMachineIcon";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../ui/empty";
import { RefreshIcon } from "../../ui/refresh-icon";
import { Skeleton } from "../../ui/skeleton";
import { Spinner } from "../../ui/spinner";
import { stackedThreadToast, toastManager } from "../../ui/toast";
import { ITEM_ROW_CLASSNAME } from "../itemRows";
import { SettingsSection } from "../settingsLayout";
import type { SettingsSearchItemId } from "../settingsSearch";
import { phoneUpdatedAt } from "./phoneUpdatedAt";
import { ProfileConfirmDialog, useDialogOrigin } from "./ProfileConfirmDialog";
import { CopyButton, LoadFailureRow, ProblemRow, ProfileRow } from "./ProfileRow";

type OpenView = Extract<ConnectView, { readonly kind: "open" }>;

export const SECTION_IDS = {
  profile: "profile",
  environments: "registered-environments",
  phones: "registered-phones",
  signOut: "sign-out",
} as const satisfies Readonly<Record<string, SettingsSearchItemId>>;

function settledSectionId(
  section: keyof typeof SECTION_IDS,
  connect: ConnectView,
): string | undefined {
  const isGrowing =
    connect.kind === "preparing" ||
    (connect.kind === "open" &&
      [connect.requests, connect.environments, connect.phones].some(
        (listing) => listing.kind === "loading",
      ));
  return isGrowing ? undefined : SECTION_IDS[section];
}

function profileClient(): ProfileClient {
  if (isElectron) return "desktop";
  return connectCliAuthRoutesEnabled() ? "hosted-browser" : "browser";
}

const LINK_TARGETS = {
  environments: "/settings/connections",
  access: "/settings/access",
  "shared-context": "/settings/shared-context",
  usage: "/usage",
} as const satisfies Record<ProfileLink, string>;

const LINKS = [
  "environments",
  "access",
  "shared-context",
  "usage",
] as const satisfies ReadonlyArray<ProfileLink>;

const DOT_CLASSNAMES = {
  up: "bg-success",
  down: "bg-destructive",
  quiet: null,
} as const satisfies Record<ReturnType<typeof presenceTone>, string | null>;

function LinkedText({ parts }: { readonly parts: ReadonlyArray<TextPart> }) {
  return parts.map(({ text, link }) =>
    link === null ? (
      text
    ) : (
      <Link
        key={link}
        to={LINK_TARGETS[link]}
        className="underline underline-offset-2 hover:text-foreground"
      >
        {text}
      </Link>
    ),
  );
}

function SectionFooter({ children }: { readonly children: ReactNode }) {
  return <p className="px-3 text-xs text-muted-foreground sm:px-4">{children}</p>;
}

function LoadingRows({ label }: { readonly label: string }) {
  return (
    <>
      {(["first", "second"] as const).map((row) => (
        <div key={row} className={ITEM_ROW_CLASSNAME} role={row === "first" ? "status" : undefined}>
          {row === "first" ? <span className="sr-only">{label}</span> : null}
          <div className="flex items-start gap-3 sm:items-center">
            <Skeleton className="my-0.5 size-4 shrink-0" />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex h-5 items-center">
                <Skeleton className="h-3.5 w-28" />
              </div>
              <div className="flex h-4 items-center">
                <Skeleton className="h-3 w-44" />
              </div>
              <div className="flex h-9 items-end sm:hidden">
                <Skeleton className="h-3.5 w-20" />
              </div>
            </div>
          </div>
        </div>
      ))}
    </>
  );
}

function ListingRows<Row>({
  listing,
  loading,
  empty,
  offline,
  onRetry,
  children,
}: {
  readonly listing: Listing<Row>;
  readonly loading: string;
  readonly empty: ReactNode;
  readonly offline: boolean;
  readonly onRetry: () => void;
  readonly children: (row: Row) => ReactNode;
}) {
  const m = useMessages();
  const nowMs = useNowMs();
  switch (listing.kind) {
    case "loading":
      return <LoadingRows label={loading} />;
    case "failed":
      return (
        <LoadFailureRow
          failure={listing.failure}
          busy={listing.retrying}
          disabled={offline}
          onRetry={onRetry}
        />
      );
    case "loaded":
      return (
        <>
          {listing.refresh.kind === "failed" ? (
            <ProblemRow
              title={staleListText(listing.loadedAt, nowMs, m)}
              busy={listing.refresh.retrying}
              onRetry={onRetry}
            />
          ) : null}
          {listing.rows.length === 0 ? empty : listing.rows.map(children)}
        </>
      );
    default: {
      const unhandled: never = listing;
      return unhandled;
    }
  }
}

function useNowMs(): number {
  return Date.parse(`${useNowMinute()}:00.000Z`);
}

export function IdentityRow({ identity }: { readonly identity: AccountIdentity }) {
  const m = useMessages();
  const { name, email, initials, signsInWithGoogle } = identity;
  return (
    <div className="flex items-center gap-3 px-3 sm:gap-4 sm:px-4">
      <span
        aria-hidden
        className="flex size-12 shrink-0 items-center justify-center rounded-full border bg-muted font-medium text-muted-foreground sm:size-14 sm:text-lg"
      >
        {initials ?? <UserRoundIcon className="size-6" />}
      </span>
      <div className="min-w-0 text-sm text-muted-foreground wrap-anywhere select-text">
        <h3 className="text-xl leading-7 font-semibold text-foreground">
          <bdi>{name ?? email ?? m(PROFILE_LABELS.identity.signedIn)}</bdi>
        </h3>
        {name === null || email === null ? null : <p>{email}</p>}
        {signsInWithGoogle ? <p>{m(PROFILE_LABELS.identity.signsInWithGoogle)}</p> : null}
      </div>
    </div>
  );
}

export function OfflineNote() {
  const m = useMessages();
  return (
    <p role="status" className="flex items-center gap-2 px-3 text-sm text-muted-foreground sm:px-4">
      <WifiOffIcon aria-hidden className="size-4 shrink-0" />
      {m(PROFILE_LABELS.page.offline)}
    </p>
  );
}

function EnvironmentRow({
  row,
  disabled,
  onDeregister,
}: {
  readonly row: RegisteredEnvironment;
  readonly disabled: boolean;
  readonly onDeregister: (row: RegisteredEnvironment, button: HTMLElement) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const formatDate = (iso: string) => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
      ? null
      : new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(date);
  };
  const dot = DOT_CLASSNAMES[presenceTone(row.presence)];
  const note = presenceNote(row.presence, m);
  return (
    <ProfileRow
      icon={<EnvironmentMachineIcon kind={row.machine} />}
      title={row.name}
      side={
        <div className="flex items-center justify-between gap-2 sm:justify-end">
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            {dot === null ? null : <ConnectionStatusDot dotClassName={dot} />}
            {presenceWord(row.presence, m)}
          </span>
          <div className="-me-2">
            <Button
              size="xs"
              variant="ghost-muted"
              aria-label={gt`Deregister ${{ name: row.name }}`}
              disabled={disabled}
              onClick={(event) => onDeregister(row, event.currentTarget)}
            >
              {m(PROFILE_LABELS.environments.deregister)}
            </Button>
          </div>
        </div>
      }
    >
      <p>{environmentFacts(row, formatDate, m)}</p>
      {note === null ? null : <p>{note}</p>}
    </ProfileRow>
  );
}

function NoEnvironments({ email }: { readonly email: string | null }) {
  const m = useMessages();
  const command = joinCommand(email);
  return (
    <Empty size="compact">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ServerIcon />
        </EmptyMedia>
        <EmptyTitle>{m(PROFILE_LABELS.environments.empty)}</EmptyTitle>
        <EmptyDescription>{m(PROFILE_LABELS.environments.runCommand)}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <code
          dir="ltr"
          className="max-w-full rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs text-foreground wrap-anywhere select-all"
        >
          {command.split(" ").map((word, index) => (
            <Fragment key={word}>
              {index === 0 ? null : " "}
              <span className="inline-block max-w-full">{word}</span>
            </Fragment>
          ))}
        </code>
        <CopyButton value={command} label={m(PROFILE_LABELS.page.copy)} />
      </EmptyContent>
    </Empty>
  );
}

function useRemoval<Row, Input>({
  command,
  input,
  labels,
}: {
  readonly command: AtomCommand<Input, unknown, unknown>;
  readonly input: (row: Row) => Input;
  readonly labels: { readonly removed: string; readonly failed: string };
}) {
  const m = useMessages();
  const run = useAtomCommand(command);
  const origin = useDialogOrigin();
  const [asked, setAsked] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);

  const remove = async (row: Row) => {
    const result = await run(input(row));
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: m(labels.removed) });
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const cause = squashAtomCommandFailure(result);
    const traceId = findErrorTraceId(cause);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(labels.failed),
        description:
          relayFailureReason(cause, m) ??
          thrownErrorMessage(cause, m) ??
          m(PROFILE_LABELS.page.tryLater),
        ...(traceId === null
          ? {}
          : {
              actionProps: {
                children: m(PROFILE_LABELS.page.copyTraceId),
                onClick: () => void navigator.clipboard?.writeText(traceId),
              },
              actionVariant: "outline",
            }),
        data: { hideCopyButton: true },
      }),
    );
  };
  const confirm = async () => {
    if (asked === null) return;
    setBusy(true);
    await remove(asked);
    setBusy(false);
    setAsked(null);
  };

  return {
    asked,
    ask: (row: Row, button: HTMLElement) => {
      origin.remember(button);
      setAsked(row);
    },
    dialog: {
      busy,
      returnFocus: origin.returnFocus,
      onConfirm: () => void confirm(),
      onCancel: () => setAsked(null),
    },
  };
}

export function EnvironmentsSection({
  identity,
  view,
  refreshing,
  onRefresh,
  onRetry,
}: {
  readonly identity: AccountIdentity;
  readonly view: OpenView;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
  readonly onRetry: () => void;
}) {
  const m = useMessages();
  const nowMs = useNowMs();
  const { asked, ask, dialog } = useRemoval({
    command: deregisterManagedRelayEnvironmentCommand,
    input: ({ environmentId }: RegisteredEnvironment) => ({
      accountId: identity.userId,
      environmentId,
    }),
    labels: {
      removed: PROFILE_LABELS.environments.deregistered,
      failed: PROFILE_LABELS.environments.deregisterFailed,
    },
  });
  const { environments, deviceOffline } = view;
  const title = m(PROFILE_LABELS.environments.title);
  const checked = environments.kind === "loaded" ? checkedText(environments.rows, nowMs, m) : null;

  return (
    <div className="space-y-2.5">
      <SettingsSection
        id={settledSectionId("environments", view)}
        aria-label={title}
        title={title}
        description={<LinkedText parts={environmentsNote(m)} />}
        headerAction={
          <div className="-me-2">
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={deviceOffline}
              aria-disabled={refreshing || undefined}
              aria-busy={refreshing}
              onClick={() => {
                if (!refreshing) onRefresh();
              }}
            >
              <RefreshIcon refreshing={refreshing} />
              <span className="max-sm:sr-only">{m(PROFILE_LABELS.page.refresh)}</span>
            </Button>
          </div>
        }
      >
        <ListingRows
          listing={environments}
          loading={m(PROFILE_LABELS.environments.loading)}
          empty={<NoEnvironments email={identity.email} />}
          offline={deviceOffline}
          onRetry={onRetry}
        >
          {(row) => (
            <EnvironmentRow
              key={row.environmentId}
              row={row}
              disabled={deviceOffline}
              onDeregister={ask}
            />
          )}
        </ListingRows>
      </SettingsSection>
      {checked === null ? null : <SectionFooter>{checked}</SectionFooter>}
      <ProfileConfirmDialog text={asked === null ? null : deregisterText(asked, m)} {...dialog} />
    </div>
  );
}

function PhoneListRow({
  row,
  disabled,
  onRemove,
}: {
  readonly row: PhoneRow;
  readonly disabled: boolean;
  readonly onRemove: (row: PhoneRow, button: HTMLElement) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const labels = PROFILE_LABELS.phones;
  const hasPush = row.alerts.kind !== "off";
  return (
    <ProfileRow
      icon={<SmartphoneIcon />}
      title={row.name}
      side={
        <div className="flex items-center justify-between gap-2 sm:justify-end">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={hasPush ? "success" : "outline"}>
              {m(hasPush ? labels.pushOn : labels.pushOff)}
            </Badge>
            <Badge variant={row.liveActivities ? "success" : "outline"}>
              {m(row.liveActivities ? labels.liveActivitiesOn : labels.liveActivitiesOff)}
            </Badge>
          </div>
          <div className="-me-2">
            <Button
              size="xs"
              variant="ghost-muted"
              aria-label={gt`Remove ${{ name: row.name }}`}
              disabled={disabled}
              onClick={(event) => onRemove(row, event.currentTarget)}
            >
              {m(labels.remove)}
            </Button>
          </div>
        </div>
      }
    >
      <p>
        {phoneSystem(row)} · {phoneUpdatedAt(row, locale, timestampFormat, m)}
      </p>
      {hasPush ? <p>{phoneAlerts(row, m)}</p> : null}
    </ProfileRow>
  );
}

export function PhonesSection({
  accountId,
  view,
  onRetry,
}: {
  readonly accountId: string;
  readonly view: OpenView;
  readonly onRetry: () => void;
}) {
  const m = useMessages();
  const { asked, ask, dialog } = useRemoval({
    command: removeManagedRelayPhoneCommand,
    input: ({ deviceId }: PhoneRow) => ({ accountId, deviceId }),
    labels: {
      removed: PROFILE_LABELS.phones.removed,
      failed: PROFILE_LABELS.phones.removeFailed,
    },
  });
  const title = m(PROFILE_LABELS.phones.title);
  return (
    <div className="space-y-2.5">
      <SettingsSection id={settledSectionId("phones", view)} aria-label={title} title={title}>
        <ListingRows
          listing={view.phones}
          loading={m(PROFILE_LABELS.phones.loading)}
          empty={
            <p className={cn(ITEM_ROW_CLASSNAME, "text-sm text-muted-foreground")}>
              {m(PROFILE_LABELS.phones.empty)}
            </p>
          }
          offline={view.deviceOffline}
          onRetry={onRetry}
        >
          {(row) => (
            <PhoneListRow
              key={row.deviceId}
              row={row}
              disabled={view.deviceOffline}
              onRemove={ask}
            />
          )}
        </ListingRows>
      </SettingsSection>
      <SectionFooter>
        <LinkedText parts={phonesFooter(profileClient(), m)} />
      </SectionFooter>
      <ProfileConfirmDialog text={asked === null ? null : removePhoneText(asked, m)} {...dialog} />
    </div>
  );
}

export function RelatedSettingsSection({
  sharedContext,
}: {
  readonly sharedContext: SharedContextHint;
}) {
  const m = useMessages();
  const client = profileClient();
  return (
    <SettingsSection title={m(PROFILE_LABELS.links.title)}>
      {LINKS.map((link) => {
        const { label, detail } = linkText(link, client, m);
        const value = link === "shared-context" ? sharedContextText(sharedContext, m) : null;
        return (
          <Link
            key={link}
            to={LINK_TARGETS[link]}
            className={cn(
              ITEM_ROW_CLASSNAME,
              "flex items-center gap-3 text-xs text-muted-foreground outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            )}
          >
            <span className="min-w-0 flex-1 space-y-1">
              <span className="block text-sm font-medium text-foreground">{label}</span>
              {detail === null ? null : <span className="block">{detail}</span>}
            </span>
            {value === null ? null : <span className="shrink-0">{value}</span>}
            <ChevronRightIcon aria-hidden className="size-4 shrink-0" />
          </Link>
        );
      })}
    </SettingsSection>
  );
}

const SIGN_OUT_REACHES = [
  ["this-device", PROFILE_LABELS.signOut.thisDevice],
  ["other-devices", PROFILE_LABELS.signOut.otherDevices],
] as const satisfies ReadonlyArray<readonly [SignOutReach, string]>;

interface SignOutOutcome {
  readonly reach: SignOutReach;
  readonly result: SignOutResult;
}

function SignOutOutcomeLine({ reach, result }: SignOutOutcome) {
  const m = useMessages();
  if (result.kind === "failed") {
    return (
      <p role="alert" className="text-xs text-destructive-foreground">
        {signOutFailedText(reach, result, m)}
      </p>
    );
  }
  return reach === "this-device" ? null : (
    <p role="status" className="text-xs text-muted-foreground">
      {otherDevicesDoneText(profileClient(), m)}
    </p>
  );
}

export function SignOutSection({ connect }: { readonly connect: ConnectView }) {
  const m = useMessages();
  const { signOut } = useAuth();
  const origin = useDialogOrigin();
  const [asked, setAsked] = useState<SignOutReach | null>(null);
  const [running, setRunning] = useState<SignOutReach | null>(null);
  const [outcome, setOutcome] = useState<SignOutOutcome | null>(null);
  const title = m(PROFILE_LABELS.signOut.title);

  const confirm = async () => {
    if (asked === null) return;
    setAsked(null);
    setOutcome(null);
    setRunning(asked);
    const result = await signOut(asked);
    setRunning(null);
    setOutcome({ reach: asked, result });
  };

  return (
    <>
      <SettingsSection id={settledSectionId("signOut", connect)} aria-label={title} title={title}>
        {SIGN_OUT_REACHES.map(([reach, label]) => {
          const isRunning = running === reach;
          return (
            <div key={reach} className={ITEM_ROW_CLASSNAME} aria-busy={isRunning}>
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <h3 className="text-sm font-medium text-foreground">{m(label)}</h3>
                  {outcome?.reach === reach ? <SignOutOutcomeLine {...outcome} /> : null}
                </div>
                {isRunning ? <Spinner size="sm" tone="muted" /> : null}
                <Button
                  size="xs"
                  variant="outline"
                  aria-label={m(label)}
                  disabled={running !== null && !isRunning}
                  aria-disabled={isRunning || undefined}
                  onClick={(event) => {
                    if (isRunning) return;
                    origin.remember(event.currentTarget);
                    setAsked(reach);
                  }}
                >
                  {title}
                </Button>
              </div>
            </div>
          );
        })}
      </SettingsSection>
      <ProfileConfirmDialog
        text={asked === null ? null : signOutText(asked, profileClient(), m)}
        returnFocus={origin.returnFocus}
        onConfirm={() => void confirm()}
        onCancel={() => setAsked(null)}
      />
    </>
  );
}
