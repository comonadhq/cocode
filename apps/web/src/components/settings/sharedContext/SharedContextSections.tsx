import { SharedContextPage, type SharedContextFlow } from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts";
import type { ImportGrantId, RecordId } from "@cocode/contracts/sharedContext";
import { MoreHorizontalIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";

import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../ui/menu";
import { Meter } from "../../ui/meter";
import { RefreshIcon } from "../../ui/refresh-icon";
import { Spinner } from "../../ui/spinner";
import { Switch } from "../../ui/switch";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { FoldedSettingsSection } from "../FoldedSettingsSection";
import { SettingsRow, SettingsSection, scrollToSettingsTarget } from "../settingsLayout";

export type OnIntent = (intent: SharedContextFlow.Intent, opener: HTMLElement | null) => void;

interface Controls {
  readonly busy: boolean;
  readonly onIntent: OnIntent;
}

export const SECTION_IDS = {
  summary: "shared-context",
  attention: "shared-context-attention",
  records: "shared-context-records",
  projects: "shared-context-projects",
  destinations: "shared-context-destinations",
  imports: "shared-context-imports",
  dayDream: "shared-context-day-dream",
  environments: "shared-context-environments",
  history: "shared-context-history",
} as const;

const BADGE_VARIANT = {
  success: "success",
  warning: "warning",
  error: "error",
  info: "info",
  neutral: "outline",
} as const satisfies Record<SharedContextPage.Tone, string>;

const dangerous = (intent: SharedContextFlow.Intent) =>
  intent.kind === "clear-held" || SharedContextPage.isDangerous(intent);

export function StatusBadge({ status }: { readonly status: SharedContextPage.Status }) {
  return <Badge variant={BADGE_VARIANT[status.tone]}>{status.label}</Badge>;
}

function Note({ children }: { readonly children: ReactNode }) {
  return (
    <div role="status" className="px-3 py-3 sm:px-4">
      <p className="text-pretty text-sm text-muted-foreground">{children}</p>
    </div>
  );
}

function useSectionFallback<Control extends HTMLElement>(shown = true) {
  const control = useRef<Control>(null);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Moves DOM focus to the section when a focused control leaves.
  useEffect(() => {
    if (!shown) return;
    const section = control.current?.closest("section") ?? null;
    return () => {
      const focused = document.activeElement;
      if (focused !== null && focused !== document.body) return;
      if (section?.isConnected) section.focus({ preventScroll: true });
    };
  }, [shown]);
  return control;
}

function IntentButton({
  intent,
  name,
  variant = "outline",
  icon,
  disabled = false,
  busy,
  onIntent,
}: Controls & {
  readonly intent: SharedContextFlow.Intent;
  readonly name?: string | undefined;
  readonly variant?: "default" | "outline" | "ghost-muted" | undefined;
  readonly icon?: ReactNode;
  readonly disabled?: boolean | undefined;
}) {
  const button = useSectionFallback<HTMLButtonElement>();
  return (
    <Button
      ref={button}
      size="xs"
      variant={dangerous(intent) ? "destructive-outline" : variant}
      aria-label={name}
      disabled={busy || disabled}
      onClick={(event) => onIntent(intent, event.currentTarget)}
    >
      {icon}
      {intent.label}
    </Button>
  );
}

function RowButton({
  action,
  variant,
  disabled,
  ...controls
}: Controls & {
  readonly action: SharedContextPage.RowAction;
  readonly variant?: "default" | "outline" | "ghost-muted";
  readonly disabled?: boolean;
}) {
  return (
    <IntentButton
      intent={action.intent}
      name={action.name}
      variant={variant}
      disabled={disabled}
      {...controls}
    />
  );
}

function ToggleSwitch({
  toggle,
  disabled = false,
  busy,
  onIntent,
}: Controls & { readonly toggle: SharedContextPage.Toggle; readonly disabled?: boolean }) {
  const element = useRef<HTMLElement>(null);
  return (
    <Switch
      ref={element}
      checked={toggle.checked}
      aria-label={toggle.name}
      disabled={busy || disabled}
      onCheckedChange={() => onIntent(toggle.intent, element.current)}
    />
  );
}

function ActionMenu({
  name,
  actions,
  busy,
  onIntent,
}: Controls & {
  readonly name: string;
  readonly actions: ReadonlyArray<SharedContextPage.RowAction | null>;
}) {
  const present = actions.filter((action) => action !== null);
  const trigger = useSectionFallback<HTMLButtonElement>(present.length > 0);
  const safe = present.filter((action) => !dangerous(action.intent));
  const risky = present.filter((action) => dangerous(action.intent));
  if (present.length === 0) return null;
  const item = (action: SharedContextPage.RowAction) => (
    <MenuItem
      key={action.name}
      aria-label={action.name}
      variant={dangerous(action.intent) ? "destructive" : "default"}
      onClick={() => onIntent(action.intent, trigger.current)}
    >
      {action.intent.label}
    </MenuItem>
  );
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button ref={trigger} size="icon-sm" variant="ghost" disabled={busy} aria-label={name} />
        }
      >
        <MoreHorizontalIcon className="size-4" />
      </MenuTrigger>
      <MenuPopup align="end">
        {safe.map(item)}
        {safe.length > 0 && risky.length > 0 ? <MenuSeparator /> : null}
        {risky.map(item)}
      </MenuPopup>
    </Menu>
  );
}

export interface PageCursor<Cursor> {
  readonly onPage: (after: Cursor | null) => void;
}

function Paging<Cursor>({
  paging,
  busy,
  cursor,
}: {
  readonly paging: SharedContextPage.Paging<Cursor> | null;
  readonly busy: boolean;
  readonly cursor: PageCursor<Cursor>;
}) {
  if (paging === null) return null;
  const { first, next } = paging;
  const onPage = cursor.onPage;
  return (
    <div className="flex items-center justify-end gap-1 px-3 py-2 sm:px-4">
      {first === null ? null : <PageButton page={first} busy={busy} onPress={() => onPage(null)} />}
      {next === null ? null : (
        <PageButton page={next} busy={busy} onPress={() => onPage(next.after)} />
      )}
    </div>
  );
}

function PageButton({
  page,
  busy,
  onPress,
}: {
  readonly page: { readonly label: string; readonly name: string };
  readonly busy: boolean;
  readonly onPress: () => void;
}) {
  const button = useSectionFallback<HTMLButtonElement>();
  return (
    <Button
      ref={button}
      size="xs"
      variant="ghost-muted"
      aria-label={page.name}
      disabled={busy}
      onClick={onPress}
    >
      {page.label}
    </Button>
  );
}

function ListLoadRow({
  list,
  onRetry,
}: {
  readonly list: Exclude<SharedContextPage.ListView, { readonly kind: "loaded" }>;
  readonly onRetry: () => void;
}) {
  return list.kind === "loading" ? (
    <SettingsRow title={list.title} aria-busy />
  ) : (
    <SettingsRow
      title={list.title}
      description={list.detail}
      role="alert"
      control={<RetryButton failure={list} onRetry={onRetry} />}
    />
  );
}

function UsageAmount({ usage }: { readonly usage: SharedContextPage.Usage }) {
  const amount = usage.amount;
  switch (amount.kind) {
    case "limited":
      return (
        <Meter
          label={usage.name}
          value={amount.usedBytes}
          max={amount.limitBytes}
          text={amount.text}
          tone={amount.tone}
        />
      );
    case "no-limit":
      return amount.text;
    default: {
      const unhandled: never = amount;
      return unhandled;
    }
  }
}

export function RetryButton({
  failure,
  onRetry,
}: {
  readonly failure: SharedContextPage.LoadFailure;
  readonly onRetry: () => void;
}) {
  return (
    <Button
      size="xs"
      variant="outline"
      aria-disabled={failure.retrying}
      aria-busy={failure.retrying}
      onClick={() => {
        if (!failure.retrying) onRetry();
      }}
    >
      {failure.retry}
    </Button>
  );
}

export function SummarySection({
  summary,
  checked,
  refreshing,
  failure,
  onRefresh,
  ...controls
}: Controls & {
  readonly summary: SharedContextPage.Summary;
  readonly checked: string;
  readonly refreshing: boolean;
  readonly failure: SharedContextPage.LoadFailure | null;
  readonly onRefresh: () => void;
}) {
  const next = summary.coverage.next;
  return (
    <SettingsSection
      id={SECTION_IDS.summary}
      title={summary.title}
      headerAction={
        <div className="flex items-center gap-1">
          <span role="status" className="text-xs text-muted-foreground max-sm:sr-only">
            {checked}
          </span>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={SharedContextPage.LABELS.refresh}
                  aria-disabled={refreshing}
                  aria-busy={refreshing}
                  onClick={() => {
                    if (!refreshing) onRefresh();
                  }}
                >
                  <RefreshIcon size="xs" refreshing={refreshing} />
                </Button>
              }
            />
            <TooltipPopup side="top">{SharedContextPage.LABELS.refresh}</TooltipPopup>
          </Tooltip>
        </div>
      }
    >
      {failure === null ? null : (
        <SettingsRow
          title={failure.title}
          description={failure.detail}
          role="alert"
          control={<RetryButton failure={failure} onRetry={onRefresh} />}
        />
      )}
      <SettingsRow
        title={<StatusBadge status={summary.coverage} />}
        description={summary.coverage.detail}
        control={
          next === null ? null : <IntentButton intent={next} variant="default" {...controls} />
        }
      />
      <SettingsRow
        title={summary.capture.title}
        description={summary.capture.meaning}
        control={
          <>
            <span className="text-xs text-muted-foreground">{summary.capture.status.label}</span>
            <ToggleSwitch toggle={summary.capture} {...controls} />
          </>
        }
      />
      <SettingsRow
        title={
          <span className="flex flex-wrap items-center gap-1.5">
            {summary.usage.name}
            {summary.usage.status === null ? null : <StatusBadge status={summary.usage.status} />}
          </span>
        }
        description={summary.usage.detail}
        status={<UsageAmount usage={summary.usage} />}
        control={<IntentButton intent={summary.changeLimit} {...controls} />}
      />
      <Note>{summary.meaning}</Note>
    </SettingsSection>
  );
}

function RequestRowView({
  request,
  ...controls
}: Controls & { readonly request: SharedContextPage.RequestRow }) {
  return (
    <SettingsRow
      title={request.title}
      description={request.description}
      status={
        <span className="flex flex-col gap-1">
          <span>{request.proposer}</span>
          {request.review?.blocked ? <span>{request.review.blocked}</span> : null}
        </span>
      }
      control={
        <div className="flex flex-wrap items-center gap-1.5">
          {request.review === null ? null : (
            <RowButton
              action={request.review}
              variant="default"
              disabled={request.review.blocked !== null}
              {...controls}
            />
          )}
          {request.approve === null ? null : (
            <RowButton action={request.approve} variant="default" {...controls} />
          )}
          <RowButton action={request.reject} variant="ghost-muted" {...controls} />
        </div>
      }
    />
  );
}

export function AttentionSection({
  attention,
  onReview,
  ...controls
}: Controls & {
  readonly attention: SharedContextPage.Attention;
  readonly onReview: (filter: SharedContextPage.RecordFilter) => void;
}) {
  const review = attention.review;
  return (
    <SettingsSection id={SECTION_IDS.attention} title={attention.title}>
      {attention.requests.map((request) => (
        <RequestRowView key={request.key} request={request} {...controls} />
      ))}
      {review === null ? null : (
        <SettingsRow
          title={review.label}
          control={
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                onReview(review.filter);
                scrollToSettingsTarget(SECTION_IDS.records, { highlight: false });
              }}
            >
              {review.action}
            </Button>
          }
        />
      )}
      {attention.empty === null ? null : <SettingsRow title={attention.empty} />}
    </SettingsSection>
  );
}

function RecordRowView({
  row,
  ...controls
}: Controls & { readonly row: SharedContextPage.RecordRow }) {
  const last = row.decisions.length - 1;
  return (
    <SettingsRow
      title={
        <span className="flex flex-wrap items-center gap-1.5">
          <Badge variant={BADGE_VARIANT[row.tone]}>{row.kindLabel}</Badge>
          <span className="font-normal text-muted-foreground">{row.scopeLabel}</span>
        </span>
      }
      control={<ActionMenu name={row.moreName} actions={row.more} {...controls} />}
    >
      <div className="space-y-2 pb-2.5">
        <p className="whitespace-pre-line text-pretty break-words text-sm text-foreground">
          {row.text}
        </p>
        {row.currentMemory === null ? null : (
          <p className="whitespace-pre-line text-pretty break-words border-l-2 border-border pl-2 text-sm text-muted-foreground">
            {row.currentMemory.kind === "loaded" ? (
              <span className="font-medium text-foreground">
                {SharedContextPage.LABELS.currentMemory}:{" "}
              </span>
            ) : null}
            {row.currentMemory.text}
          </p>
        )}
        <p className="text-xs text-muted-foreground">{row.provenance}</p>
        {row.decisions.length === 0 ? null : (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {row.decisions.map((action, index) => (
              <RowButton
                key={action.name}
                action={action}
                variant={index === 0 ? "default" : index === last ? "ghost-muted" : "outline"}
                {...controls}
              />
            ))}
          </div>
        )}
      </div>
    </SettingsRow>
  );
}

export function RecordsSection({
  records,
  selected,
  failure,
  onRetry,
  onFilter,
  cursor,
  ...controls
}: Controls & {
  readonly records: SharedContextPage.Records;
  readonly selected: SharedContextPage.RecordFilter;
  readonly failure: SharedContextPage.LoadFailure | null;
  readonly onRetry: () => void;
  readonly onFilter: (filter: SharedContextPage.RecordFilter) => void;
  readonly cursor: PageCursor<RecordId>;
}) {
  const pending = selected !== records.filter;
  const failed = pending && failure !== null && !failure.retrying ? failure : null;
  const loading = pending && failed === null;
  const pressed = failed === null ? records.filter : selected;
  return (
    <SettingsSection
      id={SECTION_IDS.records}
      title={records.title}
      headerAction={
        <IntentButton
          intent={records.addMemory}
          variant="ghost-muted"
          icon={<PlusIcon className="size-3" />}
          {...controls}
        />
      }
    >
      <div className="px-3 py-2.5 sm:px-4">
        <ToggleGroup
          aria-label={records.filterName}
          aria-busy={loading}
          value={[pressed]}
          onValueChange={(value) => {
            const next =
              records.filters.find((filter) => value.includes(filter.value))?.value ?? pressed;
            if (next !== selected) onFilter(next);
          }}
        >
          {records.filters.map((filter) => (
            <Toggle key={filter.value} value={filter.value}>
              {filter.label}
              {filter.count === null ? null : (
                <Badge size="sm" variant="info">
                  {filter.count}
                </Badge>
              )}
              {loading && filter.value === selected ? (
                <Spinner size="xs" tone="muted" aria-hidden />
              ) : null}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      {records.list.kind !== "loaded" ? (
        <ListLoadRow list={records.list} onRetry={onRetry} />
      ) : failed !== null ? (
        <SettingsRow
          title={SharedContextPage.LABELS.filterFailed}
          control={<RetryButton failure={failed} onRetry={onRetry} />}
        />
      ) : records.empty !== null ? (
        <SettingsRow title={records.empty} />
      ) : (
        records.rows.map((row) => <RecordRowView key={row.key} row={row} {...controls} />)
      )}
      {failed === null ? (
        <Paging paging={records.paging} busy={controls.busy || pending} cursor={cursor} />
      ) : null}
    </SettingsSection>
  );
}

function LinkRowView({
  link,
  ...controls
}: Controls & { readonly link: SharedContextPage.LinkRow }) {
  const place = `${link.checkout} · ${link.environment}`;
  if (link.state !== "active")
    return (
      <SettingsRow
        className="ps-7 sm:ps-8"
        title={place}
        description={link.path ?? undefined}
        status={
          <span className="flex flex-wrap items-center gap-1.5">
            <StatusBadge status={link.status} />
            {link.detail}
          </span>
        }
      />
    );
  return (
    <SettingsRow
      className="ps-7 sm:ps-8"
      title={place}
      description={[link.path, link.workScope.label].filter((part) => part !== null).join(" · ")}
      status={
        <span className="flex flex-wrap items-center gap-1.5">
          <StatusBadge status={link.status} />
          {link.detail}
        </span>
      }
      control={
        <>
          <ToggleSwitch toggle={link.capture} {...controls} />
          <ActionMenu
            name={link.moreName}
            actions={[link.workScope.choose, link.workScope.clear, link.unlink]}
            {...controls}
          />
        </>
      }
    />
  );
}

export function ProjectsSection({
  projects,
  ...controls
}: Controls & { readonly projects: SharedContextPage.Projects }) {
  return (
    <SettingsSection
      id={SECTION_IDS.projects}
      title={projects.title}
      headerAction={
        <div className="flex flex-wrap items-center justify-end gap-1">
          {projects.link === null ? null : (
            <IntentButton
              intent={projects.link}
              variant="ghost-muted"
              icon={<PlusIcon className="size-3" />}
              {...controls}
            />
          )}
          <IntentButton
            intent={projects.create}
            variant="ghost-muted"
            icon={<PlusIcon className="size-3" />}
            {...controls}
          />
        </div>
      }
    >
      {projects.empty === null ? null : (
        <SettingsRow title={projects.empty} description={projects.meaning} />
      )}
      {projects.rows.map((project) => (
        <div key={project.key}>
          <SettingsRow
            title={project.name}
            description={project.summary}
            control={
              <ActionMenu
                name={project.moreName}
                actions={[project.addMemory, project.deleteHistory]}
                {...controls}
              />
            }
          />
          {project.links.map((link) => (
            <LinkRowView key={link.key} link={link} {...controls} />
          ))}
        </div>
      ))}
      {projects.linkHint === null || projects.empty !== null ? null : (
        <Note>{projects.linkHint}</Note>
      )}
    </SettingsSection>
  );
}

export function DestinationsSection({
  destinations,
  onAdd,
  ...controls
}: Controls & {
  readonly destinations: SharedContextPage.Destinations;
  readonly onAdd: (opener: HTMLElement) => void;
}) {
  return (
    <SettingsSection
      id={SECTION_IDS.destinations}
      title={destinations.title}
      headerAction={
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={controls.busy}
          onClick={(event) => onAdd(event.currentTarget)}
        >
          <PlusIcon className="size-3" />
          {destinations.add}
        </Button>
      }
    >
      {destinations.empty === null ? null : (
        <SettingsRow title={destinations.empty} description={destinations.meaning} />
      )}
      {destinations.rows.map((row) => (
        <SettingsRow
          key={row.key}
          title={row.label}
          description={`${row.kindLabel} · ${row.environment}`}
          control={
            <>
              <span className="text-xs text-muted-foreground">{row.status.label}</span>
              <ToggleSwitch toggle={row.sharing} {...controls} />
            </>
          }
        />
      ))}
    </SettingsSection>
  );
}

function FolderMenu({
  actions,
  busy,
  onIntent,
}: Controls & { readonly actions: ReadonlyArray<SharedContextFlow.Intent> }) {
  const first = actions[0];
  const trigger = useSectionFallback<HTMLButtonElement>(first?.kind === "form");
  if (first?.kind !== "form") return null;
  return (
    <Menu>
      <MenuTrigger
        render={<Button ref={trigger} size="xs" variant="ghost-muted" disabled={busy} />}
      >
        <PlusIcon className="size-3" />
        {first.form.submitLabel}
      </MenuTrigger>
      <MenuPopup align="end">
        {actions.map((action) => (
          <MenuItem key={action.label} onClick={() => onIntent(action, trigger.current)}>
            {action.label}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

export function ImportsSection({
  imports,
  cursor,
  onRetry,
  ...controls
}: Controls & {
  readonly imports: SharedContextPage.Imports;
  readonly cursor: PageCursor<ImportGrantId>;
  readonly onRetry: () => void;
}) {
  return (
    <SettingsSection
      id={SECTION_IDS.imports}
      title={imports.title}
      headerAction={<FolderMenu actions={imports.addFolder} {...controls} />}
    >
      {imports.empty === null ? null : (
        <SettingsRow title={imports.empty} description={imports.meaning} />
      )}
      {imports.addFolderHint === null ? null : <Note>{imports.addFolderHint}</Note>}
      {imports.folders.map((folder) => (
        <SettingsRow
          key={folder.key}
          title={`${folder.label} · ${folder.environment}`}
          description={`${folder.path} · ${folder.source}`}
          status={
            <span className="flex flex-wrap items-center gap-1.5">
              <StatusBadge status={folder.status} />
              {folder.review?.blocked ?? null}
            </span>
          }
          control={
            <>
              {folder.review === null ? null : (
                <RowButton
                  action={folder.review}
                  disabled={folder.review.blocked !== null}
                  {...controls}
                />
              )}
              {folder.approveAgain === null ? null : (
                <RowButton action={folder.approveAgain} {...controls} />
              )}
              <ActionMenu name={folder.moreName} actions={[folder.revoke]} {...controls} />
            </>
          }
        />
      ))}
      {imports.list.kind === "loaded" ? null : (
        <ListLoadRow list={imports.list} onRetry={onRetry} />
      )}
      {imports.grants.map((grant) => (
        <SettingsRow
          key={grant.key}
          title={grant.project}
          description={grant.detail}
          status={
            <span className="flex flex-wrap items-center gap-1.5">
              <StatusBadge status={grant.status} />
              {grant.retry?.blocked ?? null}
            </span>
          }
          control={
            grant.retry === null ? null : (
              <RowButton
                action={grant.retry}
                disabled={grant.retry.blocked !== null}
                {...controls}
              />
            )
          }
        />
      ))}
      <Paging paging={imports.paging} busy={controls.busy} cursor={cursor} />
      <Note>{imports.detectionLimit}</Note>
    </SettingsSection>
  );
}

export function DayDreamSection({
  dayDream,
  checking,
  onCheckModels,
  ...controls
}: Controls & {
  readonly dayDream: SharedContextPage.DayDream;
  readonly checking: boolean;
  readonly onCheckModels: (opener: HTMLElement) => void;
}) {
  const status = dayDream.status;
  const toggle = status.enabled ? dayDream.disable : dayDream.enable;
  const check = dayDream.checkModels;
  const models = dayDream.models;
  const lines = [
    ...(models.kind === "checked" ? models.rows.map((row) => row.text) : []),
    ...check.skipped.map((item) => item.reason),
  ];
  return (
    <SettingsSection id={SECTION_IDS.dayDream} title={dayDream.title}>
      <SettingsRow
        title={
          <span className="flex flex-wrap items-center gap-1.5">
            {dayDream.title}
            <StatusBadge status={status} />
          </span>
        }
        description={dayDream.meaning}
        status={status.blocker}
        control={
          <>
            {dayDream.running === null ? null : (
              <Button size="xs" variant="outline" disabled>
                {dayDream.running}
              </Button>
            )}
            {dayDream.runNow === null ? null : (
              <IntentButton intent={dayDream.runNow} {...controls} />
            )}
            {toggle === null ? (
              <Switch checked={status.enabled} disabled aria-label={dayDream.title} />
            ) : (
              <ToggleSwitch
                toggle={{ checked: status.enabled, name: dayDream.title, intent: toggle }}
                {...controls}
              />
            )}
          </>
        }
      />
      <SettingsRow
        title={dayDream.schedule}
        control={<IntentButton intent={dayDream.edit} {...controls} />}
      />
      <SettingsRow
        title={
          checking
            ? SharedContextPage.LABELS.checkingModels
            : models.kind === "unchecked"
              ? models.hint
              : SharedContextPage.LABELS.checkedModels
        }
        description={check.blocked ?? SharedContextPage.LABELS.dayDreamModel.web}
        status={
          lines.length === 0 ? null : (
            <ul className="space-y-0.5">
              {lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )
        }
        control={
          <Button
            size="xs"
            variant="outline"
            disabled={controls.busy || checking || check.blocked !== null}
            aria-busy={checking}
            onClick={(event) => onCheckModels(event.currentTarget)}
          >
            {check.label}
          </Button>
        }
      />
      {dayDream.due === null ? null : <Note>{dayDream.due}</Note>}
      {dayDream.runs.map((run) => (
        <SettingsRow
          key={run.key}
          title={run.title}
          description={run.detail}
          status={<StatusBadge status={run.status} />}
          control={<RowButton action={run.outcomes} variant="ghost-muted" {...controls} />}
        />
      ))}
      {dayDream.olderRuns === null ? null : <Note>{dayDream.olderRuns}</Note>}
    </SettingsSection>
  );
}

function LocalStatus({
  local,
}: {
  readonly local: Extract<SharedContextPage.LocalCheck, { readonly kind: "checked" }>;
}) {
  return (
    <span className="flex flex-col gap-1">
      <span className="flex flex-wrap items-center gap-1.5">
        <StatusBadge status={local.status} />
        {local.detail}
      </span>
      {local.time}
      {local.notes.map((item) => (
        <span key={item.key}>{item.text}</span>
      ))}
    </span>
  );
}

export function EnvironmentsSection({
  environments,
  checking,
  onCheck,
  onClearHeld,
  ...controls
}: Controls & {
  readonly environments: SharedContextPage.Environments;
  readonly checking: ReadonlySet<EnvironmentId>;
  readonly onCheck: (target: SharedContextFlow.CheckTarget, opener: HTMLElement) => void;
  readonly onClearHeld: (environmentId: EnvironmentId, opener: HTMLElement) => void;
}) {
  return (
    <SettingsSection id={SECTION_IDS.environments} title={environments.title}>
      {environments.empty === null ? null : <SettingsRow title={environments.empty} />}
      {environments.rows.map((row) => {
        const check = row.check;
        const clear = row.local.kind === "checked" ? row.local.clearHeld : null;
        const local =
          row.local.kind === "checked" ? (
            <LocalStatus local={row.local} />
          ) : row.local.kind === "failed" ? (
            <span role="alert">{row.local.text}</span>
          ) : null;
        const blocked = check.kind === "blocked" ? <span>{check.reason}</span> : null;
        return (
          <SettingsRow
            key={row.key}
            title={
              <span className="flex flex-wrap items-center gap-1.5">
                {row.name}
                <StatusBadge status={row.status} />
                <StatusBadge status={row.connection} />
              </span>
            }
            description={row.detail}
            status={
              checking.has(row.key) ? (
                SharedContextPage.LABELS.checking
              ) : local === null && blocked === null ? null : (
                <span className="flex flex-col gap-1">
                  {local}
                  {blocked}
                </span>
              )
            }
            control={
              <div className="flex flex-wrap items-center gap-1.5">
                {row.unlink.map((action) => (
                  <RowButton key={action.name} action={action} {...controls} />
                ))}
                {clear === null ? null : (
                  <Button
                    size="xs"
                    variant="destructive-outline"
                    aria-label={clear.name}
                    disabled={controls.busy || clear.blocked !== null}
                    onClick={(event) => onClearHeld(row.key, event.currentTarget)}
                  >
                    {clear.label}
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="ghost-muted"
                  aria-label={check.name}
                  aria-busy={checking.has(row.key)}
                  disabled={controls.busy || checking.has(row.key) || check.kind === "blocked"}
                  onClick={(event) => {
                    if (check.kind === "ready") onCheck(check.target, event.currentTarget);
                  }}
                >
                  {check.label}
                </Button>
              </div>
            }
          />
        );
      })}
      <Note>{environments.meaning}</Note>
    </SettingsSection>
  );
}

export function HistorySection({
  history,
  ...controls
}: Controls & { readonly history: SharedContextPage.History }) {
  return (
    <FoldedSettingsSection id={SECTION_IDS.history} title={history.title} summary={history.summary}>
      {history.suppressions.map((row) => (
        <SettingsRow
          key={row.key}
          title={row.title}
          description={row.detail}
          status={<StatusBadge status={row.status} />}
          control={
            <>
              <RowButton action={row.view} variant="ghost-muted" {...controls} />
              {row.undo === null ? null : <RowButton action={row.undo} {...controls} />}
            </>
          }
        />
      ))}
      {history.deletions.map((row) => (
        <SettingsRow key={row.key} title={row.scope} status={<StatusBadge status={row.status} />} />
      ))}
      {history.moreDeletions === null ? null : <Note>{history.moreDeletions}</Note>}
      <SettingsRow
        title={history.deleteArchive.label}
        description={history.deleteArchiveDetail}
        control={<IntentButton intent={history.deleteArchive} {...controls} />}
      />
    </FoldedSettingsSection>
  );
}
