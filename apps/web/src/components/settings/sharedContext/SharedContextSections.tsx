import {
  SharedContextAccountCache,
  SharedContextPage,
  type SharedContextAccount,
  type SharedContextBatch,
  type SharedContextFlow,
} from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import {
  BATCH_CONTROL_ITEM_LIMIT,
  type ControlRequestId,
  type ImportGrantId,
  type RecordId,
  type SuppressionId,
} from "@cocode/contracts/sharedContext";
import { part, plural, T, useGT, Var } from "gt-react";
import { MoreHorizontalIcon, PlusIcon } from "lucide-react";
import { type ReactNode, memo, useRef } from "react";

import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../ui/menu";
import { Meter } from "../../ui/meter";
import { RefreshIcon } from "../../ui/refresh-icon";
import { Spinner } from "../../ui/spinner";
import { Switch } from "../../ui/switch";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { FoldedSettingsSection } from "../FoldedSettingsSection";
import { SettingsSection, scrollToSettingsTarget } from "../settingsLayout";
import { SharedContextRow } from "./SharedContextRow";

export type OnIntent = (
  intent: SharedContextFlow.Intent,
  opener: HTMLElement | null,
  rowKey: string,
) => void;

interface SectionControls {
  readonly busy: SharedContextAccountCache.BusyState;
  readonly onIntent: OnIntent;
}

interface RowControls {
  readonly locked: boolean;
  readonly rowKey: string;
  readonly onIntent: OnIntent;
}

const rowLocked = (busy: SharedContextAccountCache.BusyState, rowKey: string): boolean =>
  SharedContextAccountCache.flowControlLocked("initiating-row", busy, rowKey);

const dialogLocked = (busy: SharedContextAccountCache.BusyState): boolean =>
  busy.inFlight?.kind === "dialog";

export const SECTION_IDS = SharedContextPage.SECTION_IDS;

const BADGE_VARIANT = {
  success: "success",
  warning: "warning",
  error: "error",
  info: "info",
  neutral: "outline",
} as const satisfies Record<SharedContextPage.Tone, string>;

export const SharedContextViewTabs = memo(function SharedContextViewTabs({
  tabs,
  activeView,
  onSelectView,
}: {
  readonly tabs: ReadonlyArray<SharedContextPage.ViewTab>;
  readonly activeView: SharedContextPage.PageView;
  readonly onSelectView: (view: SharedContextPage.PageView) => void;
}) {
  const gt = useGT();
  const activeDescriptor = SharedContextPage.PAGE_VIEWS[activeView];
  return (
    <div className="space-y-1.5 px-3 sm:px-4">
      <ToggleGroup
        aria-label={gt`Shared context views`}
        value={[activeView]}
        onValueChange={(value) => {
          const next = tabs.find((tab) => value.includes(tab.view))?.view;
          if (next !== undefined && next !== activeView) onSelectView(next);
        }}
      >
        {tabs.map((tab) => (
          <Toggle key={tab.view} value={tab.view}>
            {tab.title}
            {tab.badge === null ? null : (
              <Badge size="sm" variant={BADGE_VARIANT[tab.badge.tone]}>
                {tab.badge.count}
              </Badge>
            )}
          </Toggle>
        ))}
      </ToggleGroup>
      <p className="text-xs text-muted-foreground">{activeDescriptor.explainer}</p>
    </div>
  );
});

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

function IntentButton({
  intent,
  name,
  variant = "outline",
  icon,
  disabled = false,
  locked,
  rowKey,
  onIntent,
}: RowControls & {
  readonly intent: SharedContextFlow.Intent;
  readonly name?: string | undefined;
  readonly variant?: "default" | "outline" | "ghost-muted" | undefined;
  readonly icon?: ReactNode;
  readonly disabled?: boolean | undefined;
}) {
  return (
    <Button
      size="xs"
      variant={dangerous(intent) ? "destructive-outline" : variant}
      aria-label={name}
      disabled={locked || disabled}
      onClick={(event) => onIntent(intent, event.currentTarget, rowKey)}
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
}: RowControls & {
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
  locked,
  rowKey,
  onIntent,
}: RowControls & { readonly toggle: SharedContextPage.Toggle; readonly disabled?: boolean }) {
  const element = useRef<HTMLElement>(null);
  return (
    <Switch
      ref={element}
      checked={toggle.checked}
      aria-label={toggle.name}
      disabled={locked || disabled}
      onCheckedChange={() => onIntent(toggle.intent, element.current, rowKey)}
    />
  );
}

function ActionMenu({
  name,
  actions,
  locked,
  rowKey,
  onIntent,
}: RowControls & {
  readonly name: string;
  readonly actions: ReadonlyArray<SharedContextPage.RowAction | null>;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const present = actions.filter((action) => action !== null);
  const safe = present.filter((action) => !dangerous(action.intent));
  const risky = present.filter((action) => dangerous(action.intent));
  if (present.length === 0) return null;
  const item = (action: SharedContextPage.RowAction) => (
    <MenuItem
      key={action.name}
      aria-label={action.name}
      variant={dangerous(action.intent) ? "destructive" : "default"}
      onClick={() => onIntent(action.intent, trigger.current, rowKey)}
    >
      {action.intent.label}
    </MenuItem>
  );
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            ref={trigger}
            size="icon-sm"
            variant="ghost"
            disabled={locked}
            aria-label={name}
          />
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

function Paging<Cursor>({
  paging,
  busy,
  onPage,
}: {
  readonly paging: SharedContextPage.Paging<Cursor> | null;
  readonly busy: boolean;
  readonly onPage: (after: Cursor | null) => void;
}) {
  if (paging === null) return null;
  const { first, next } = paging;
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
  return (
    <Button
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
    <SharedContextRow title={list.title} aria-busy />
  ) : (
    <SharedContextRow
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

export const SummarySection = memo(function SummarySection({
  summary,
  checked,
  refreshing,
  failure,
  onRefresh,
  busy,
  onIntent,
}: SectionControls & {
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
        <SharedContextRow
          title={failure.title}
          description={failure.detail}
          role="alert"
          control={<RetryButton failure={failure} onRetry={onRefresh} />}
        />
      )}
      <SharedContextRow
        title={<StatusBadge status={summary.coverage} />}
        description={summary.coverage.detail}
        control={
          next === null ? null : (
            <IntentButton
              intent={next}
              variant="default"
              locked={rowLocked(busy, "summary:coverage")}
              rowKey="summary:coverage"
              onIntent={onIntent}
            />
          )
        }
      />
      <SharedContextRow
        title={summary.capture.title}
        description={summary.capture.meaning}
        control={
          <>
            <span className="text-xs text-muted-foreground">{summary.capture.status.label}</span>
            <ToggleSwitch
              toggle={summary.capture}
              locked={rowLocked(busy, "summary:capture")}
              rowKey="summary:capture"
              onIntent={onIntent}
            />
          </>
        }
      />
      <SharedContextRow
        title={
          <span className="flex flex-wrap items-center gap-1.5">
            {summary.usage.name}
            {summary.usage.status === null ? null : <StatusBadge status={summary.usage.status} />}
          </span>
        }
        description={summary.usage.detail}
        status={<UsageAmount usage={summary.usage} />}
        control={
          <IntentButton
            intent={summary.changeLimit}
            locked={rowLocked(busy, "summary:limit")}
            rowKey="summary:limit"
            onIntent={onIntent}
          />
        }
      />
      <Note>{summary.meaning}</Note>
    </SettingsSection>
  );
});

export interface SectionBatchProps<Key extends string = string> {
  readonly enabled: boolean;
  readonly selectableIds: ReadonlySet<Key>;
  readonly selectedIds: ReadonlySet<Key>;
  readonly actions: ReadonlyArray<SharedContextBatch.BatchToolbarAction<Key>>;
  readonly note?: string | null;
  readonly busy: boolean;
  readonly onToggle: (id: Key) => void;
  readonly onSelectAll: () => void;
  readonly onClear: () => void;
  readonly onBatchAction: (
    action: SharedContextBatch.BatchToolbarAction<Key>,
    opener: HTMLElement | null,
  ) => void;
}

function BatchToolbar<Key extends string>({
  label,
  batch,
}: {
  readonly label: string;
  readonly batch: SectionBatchProps<Key>;
}) {
  if (!batch.enabled || batch.selectedIds.size === 0) return null;
  const selectedCount = batch.selectedIds.size;
  const maxSelectable = Math.min(batch.selectableIds.size, BATCH_CONTROL_ITEM_LIMIT);
  const atCap =
    selectedCount >= BATCH_CONTROL_ITEM_LIMIT &&
    batch.selectableIds.size > BATCH_CONTROL_ITEM_LIMIT;
  return (
    <div
      role="region"
      aria-label={label}
      className="flex flex-wrap items-center justify-between gap-2 border-y border-border/60 bg-muted/30 px-3 py-2 sm:px-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-foreground">
          {atCap ? (
            <T>
              <Var>{selectedCount}</Var> selected (max <Var>{BATCH_CONTROL_ITEM_LIMIT}</Var>)
            </T>
          ) : (
            <T>
              <Var>{selectedCount}</Var> selected
            </T>
          )}
        </span>
        {selectedCount < maxSelectable ? (
          <Button size="xs" variant="ghost-muted" disabled={batch.busy} onClick={batch.onSelectAll}>
            <T>Select all</T>
          </Button>
        ) : null}
        <Button size="xs" variant="ghost-muted" disabled={batch.busy} onClick={batch.onClear}>
          <T>Clear</T>
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {batch.actions.map((action, index) => (
          <Button
            key={action.key}
            size="xs"
            variant={
              action.destructive ? "destructive-outline" : index === 0 ? "default" : "outline"
            }
            disabled={batch.busy}
            onClick={(event) => batch.onBatchAction(action, event.currentTarget)}
          >
            {action.label}
          </Button>
        ))}
      </div>
      {batch.note ? (
        <p role="status" className="w-full text-xs text-muted-foreground">
          {batch.note}
        </p>
      ) : null}
    </div>
  );
}

const RequestRowView = memo(function RequestRowView({
  request,
  locked,
  rowKey,
  onIntent,
  selectable = false,
  selected = false,
  batchBusy = false,
  onToggle,
}: RowControls & {
  readonly request: SharedContextPage.RequestRow;
  readonly selectable?: boolean;
  readonly selected?: boolean;
  readonly batchBusy?: boolean;
  readonly onToggle?: ((id: ControlRequestId) => void) | undefined;
}) {
  const gt = useGT();
  return (
    <SharedContextRow
      title={
        selectable ? (
          <span className="flex items-center gap-2">
            <Checkbox
              checked={selected}
              disabled={locked || batchBusy}
              aria-label={gt`Select request: ${{ title: request.title }}`}
              onCheckedChange={() => onToggle?.(request.key)}
            />
            <span>{request.title}</span>
          </span>
        ) : (
          request.title
        )
      }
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
              locked={locked}
              rowKey={rowKey}
              onIntent={onIntent}
            />
          )}
          {request.approve === null ? null : (
            <RowButton
              action={request.approve}
              variant="default"
              locked={locked}
              rowKey={rowKey}
              onIntent={onIntent}
            />
          )}
          <RowButton
            action={request.reject}
            variant="ghost-muted"
            locked={locked}
            rowKey={rowKey}
            onIntent={onIntent}
          />
        </div>
      }
    />
  );
});

export const AttentionSection = memo(function AttentionSection({
  attention,
  onReview,
  batch,
  busy,
  onIntent,
}: SectionControls & {
  readonly attention: SharedContextPage.Attention;
  readonly onReview: (filter: SharedContextPage.RecordFilter) => void;
  readonly batch?: SectionBatchProps<ControlRequestId> | undefined;
}) {
  const gt = useGT();
  const review = attention.review;
  const showSelectAll =
    batch !== undefined &&
    batch.enabled &&
    batch.selectableIds.size > 0 &&
    batch.selectedIds.size === 0;
  return (
    <SettingsSection
      id={SECTION_IDS.attention}
      title={attention.title}
      headerAction={
        showSelectAll ? (
          <Button
            size="xs"
            variant="ghost-muted"
            aria-label={gt`Select all requests`}
            disabled={batch.busy}
            onClick={batch.onSelectAll}
          >
            <T>Select all</T>
          </Button>
        ) : undefined
      }
    >
      {batch === undefined ? null : <BatchToolbar label={gt`Selected requests`} batch={batch} />}
      {attention.requests.map((request) => {
        const key = `request:${request.key}`;
        const selectable =
          batch !== undefined && batch.enabled && batch.selectableIds.has(request.key);
        return (
          <RequestRowView
            key={request.key}
            request={request}
            locked={rowLocked(busy, key)}
            rowKey={key}
            onIntent={onIntent}
            selectable={selectable}
            selected={selectable && batch.selectedIds.has(request.key)}
            batchBusy={batch?.busy ?? false}
            onToggle={batch?.onToggle}
          />
        );
      })}
      {review === null ? null : (
        <SharedContextRow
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
      {attention.empty === null ? null : <SharedContextRow title={attention.empty} />}
    </SettingsSection>
  );
});

const RecordRowView = memo(function RecordRowView({
  row,
  locked,
  rowKey,
  onIntent,
  selectable = false,
  selected = false,
  batchBusy = false,
  onToggle,
}: RowControls & {
  readonly row: SharedContextPage.RecordRow;
  readonly selectable?: boolean;
  readonly selected?: boolean;
  readonly batchBusy?: boolean;
  readonly onToggle?: ((id: RecordId) => void) | undefined;
}) {
  const gt = useGT();
  const last = row.decisions.length - 1;
  return (
    <SharedContextRow
      virtualize="tall"
      title={
        <span className="flex flex-wrap items-center gap-1.5">
          {selectable ? (
            <Checkbox
              checked={selected}
              disabled={locked || batchBusy}
              aria-label={gt`Select: ${{ text: row.text }}`}
              onCheckedChange={() => onToggle?.(row.key)}
            />
          ) : null}
          <Badge variant={BADGE_VARIANT[row.tone]}>{row.kindLabel}</Badge>
          <span className="font-normal text-muted-foreground">{row.scopeLabel}</span>
        </span>
      }
      control={
        <ActionMenu
          name={row.moreName}
          actions={row.more}
          locked={locked}
          rowKey={rowKey}
          onIntent={onIntent}
        />
      }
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
                locked={locked}
                rowKey={rowKey}
                onIntent={onIntent}
              />
            ))}
          </div>
        )}
      </div>
    </SharedContextRow>
  );
});

export const RecordsSection = memo(function RecordsSection({
  records,
  selected,
  failure,
  onRetry,
  onFilter,
  onPage,
  batch,
  pendingBatches,
  onRetryPendingBatch,
  busy,
  onIntent,
}: SectionControls & {
  readonly records: SharedContextPage.Records;
  readonly selected: SharedContextPage.RecordFilter;
  readonly failure: SharedContextPage.LoadFailure | null;
  readonly onRetry: () => void;
  readonly onFilter: (filter: SharedContextPage.RecordFilter) => void;
  readonly onPage: (after: RecordId | null) => void;
  readonly batch?: SectionBatchProps<RecordId> | undefined;
  readonly pendingBatches?: ReadonlyArray<SharedContextAccount.PendingBatchEntry> | undefined;
  readonly onRetryPendingBatch?:
    | ((entry: SharedContextAccount.PendingBatchEntry, opener: HTMLElement | null) => void)
    | undefined;
}) {
  const gt = useGT();
  const pending = selected !== records.filter;
  const failed = pending && failure !== null && !failure.retrying ? failure : null;
  const loading = pending && failed === null;
  const pressed = failed === null ? records.filter : selected;
  const showSelectAll =
    records.list.kind === "loaded" &&
    failed === null &&
    batch !== undefined &&
    batch.enabled &&
    batch.selectableIds.size > 0 &&
    batch.selectedIds.size === 0;
  return (
    <SettingsSection
      id={SECTION_IDS.records}
      title={records.title}
      headerAction={
        <IntentButton
          intent={records.addMemory}
          variant="ghost-muted"
          icon={<PlusIcon className="size-3" />}
          locked={rowLocked(busy, "records:add")}
          rowKey="records:add"
          onIntent={onIntent}
        />
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 sm:px-4">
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
        {showSelectAll ? (
          <Button size="xs" variant="ghost-muted" disabled={batch.busy} onClick={batch.onSelectAll}>
            <T>Select all</T>
          </Button>
        ) : null}
      </div>
      {pendingBatches && pendingBatches.length > 0
        ? pendingBatches.map((entry) => (
            <SharedContextRow
              key={entry.idempotencyKey}
              role="status"
              title={gt`Unconfirmed batch action`}
              description={
                !(batch?.enabled ?? false)
                  ? gt`An earlier batch action could not be confirmed after a relay change. Retry once batch actions are available again.`
                  : entry.unresolvedDowngrade
                    ? gt`Batch actions are available again. Retry to confirm the earlier outcome.`
                    : gt`An earlier batch action did not receive a reply. Retry to confirm or finish it.`
              }
              control={
                batch?.enabled ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={batch.busy}
                    onClick={(event) => onRetryPendingBatch?.(entry, event.currentTarget)}
                  >
                    <T>Retry batch</T>
                  </Button>
                ) : null
              }
            />
          ))
        : null}
      {batch === undefined || records.list.kind !== "loaded" || failed !== null ? null : (
        <BatchToolbar label={gt`Selected records`} batch={batch} />
      )}
      {records.list.kind !== "loaded" ? (
        <ListLoadRow list={records.list} onRetry={onRetry} />
      ) : failed !== null ? (
        <SharedContextRow
          title={SharedContextPage.LABELS.filterFailed}
          control={<RetryButton failure={failed} onRetry={onRetry} />}
        />
      ) : records.empty !== null ? (
        <SharedContextRow title={records.empty} />
      ) : (
        records.rows.map((row) => {
          const key = `record:${row.key}`;
          const selectable =
            batch !== undefined && batch.enabled && batch.selectableIds.has(row.key);
          return (
            <RecordRowView
              key={row.key}
              row={row}
              locked={rowLocked(busy, key)}
              rowKey={key}
              onIntent={onIntent}
              selectable={selectable}
              selected={selectable && batch.selectedIds.has(row.key)}
              batchBusy={batch?.busy ?? false}
              onToggle={batch?.onToggle}
            />
          );
        })
      )}
      {failed === null ? (
        <Paging paging={records.paging} busy={dialogLocked(busy) || pending} onPage={onPage} />
      ) : null}
    </SettingsSection>
  );
});

const LinkRowView = memo(function LinkRowView({
  link,
  locked,
  rowKey,
  onIntent,
}: RowControls & { readonly link: SharedContextPage.LinkRow }) {
  const place = `${link.checkout} · ${link.environment}`;
  if (link.state !== "active")
    return (
      <SharedContextRow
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
    <SharedContextRow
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
          <ToggleSwitch toggle={link.capture} locked={locked} rowKey={rowKey} onIntent={onIntent} />
          <ActionMenu
            name={link.moreName}
            actions={[link.workScope.choose, link.workScope.clear, link.unlink]}
            locked={locked}
            rowKey={rowKey}
            onIntent={onIntent}
          />
        </>
      }
    />
  );
});

export const ProjectsSection = memo(function ProjectsSection({
  projects,
  busy,
  onIntent,
}: SectionControls & { readonly projects: SharedContextPage.Projects }) {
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
              locked={rowLocked(busy, "projects:link")}
              rowKey="projects:link"
              onIntent={onIntent}
            />
          )}
          <IntentButton
            intent={projects.create}
            variant="ghost-muted"
            icon={<PlusIcon className="size-3" />}
            locked={rowLocked(busy, "projects:create")}
            rowKey="projects:create"
            onIntent={onIntent}
          />
        </div>
      }
    >
      {projects.empty === null ? null : (
        <SharedContextRow title={projects.empty} description={projects.meaning} />
      )}
      {projects.rows.map((project) => {
        const projectKey = `project:${project.key}`;
        return (
          <div key={project.key}>
            <SharedContextRow
              title={project.name}
              description={project.summary}
              control={
                <>
                  {project.rename === null ? null : (
                    <RowButton
                      action={project.rename}
                      variant="ghost-muted"
                      locked={rowLocked(busy, projectKey)}
                      rowKey={projectKey}
                      onIntent={onIntent}
                    />
                  )}
                  <ActionMenu
                    name={project.moreName}
                    actions={[project.addMemory, project.deleteHistory]}
                    locked={rowLocked(busy, projectKey)}
                    rowKey={projectKey}
                    onIntent={onIntent}
                  />
                </>
              }
            />
            {project.links.map((link) => {
              const linkKey = `link:${link.key}`;
              return (
                <LinkRowView
                  key={link.key}
                  link={link}
                  locked={rowLocked(busy, linkKey)}
                  rowKey={linkKey}
                  onIntent={onIntent}
                />
              );
            })}
          </div>
        );
      })}
      {projects.linkHint === null || projects.empty !== null ? null : (
        <Note>{projects.linkHint}</Note>
      )}
    </SettingsSection>
  );
});

const DestinationRowView = memo(function DestinationRowView({
  row,
  locked,
  rowKey,
  onIntent,
}: RowControls & { readonly row: SharedContextPage.DestinationRow }) {
  return (
    <SharedContextRow
      virtualize="compact"
      title={row.label}
      description={`${row.kindLabel} · ${row.environment}`}
      control={
        <>
          <span className="text-xs text-muted-foreground">{row.status.label}</span>
          <ToggleSwitch toggle={row.sharing} locked={locked} rowKey={rowKey} onIntent={onIntent} />
        </>
      }
    />
  );
});

export const DestinationsSection = memo(function DestinationsSection({
  destinations,
  onAdd,
  busy,
  onIntent,
}: SectionControls & {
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
          disabled={rowLocked(busy, "destinations:add")}
          onClick={(event) => onAdd(event.currentTarget)}
        >
          <PlusIcon className="size-3" />
          {destinations.add}
        </Button>
      }
    >
      {destinations.empty === null ? null : (
        <SharedContextRow title={destinations.empty} description={destinations.meaning} />
      )}
      {destinations.rows.map((row) => {
        const key = `destination:${row.key}`;
        return (
          <DestinationRowView
            key={row.key}
            row={row}
            locked={rowLocked(busy, key)}
            rowKey={key}
            onIntent={onIntent}
          />
        );
      })}
    </SettingsSection>
  );
});

function FolderMenu({
  actions,
  locked,
  rowKey,
  onIntent,
}: RowControls & { readonly actions: ReadonlyArray<SharedContextFlow.Intent> }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const first = actions[0];
  if (first?.kind !== "form") return null;
  return (
    <Menu>
      <MenuTrigger
        render={<Button ref={trigger} size="xs" variant="ghost-muted" disabled={locked} />}
      >
        <PlusIcon className="size-3" />
        {first.form.submitLabel}
      </MenuTrigger>
      <MenuPopup align="end">
        {actions.map((action) => (
          <MenuItem key={action.label} onClick={() => onIntent(action, trigger.current, rowKey)}>
            {action.label}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

const FolderRowView = memo(function FolderRowView({
  folder,
  locked,
  rowKey,
  onIntent,
}: RowControls & { readonly folder: SharedContextPage.FolderRow }) {
  return (
    <SharedContextRow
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
              locked={locked}
              rowKey={rowKey}
              onIntent={onIntent}
            />
          )}
          {folder.approveAgain === null ? null : (
            <RowButton
              action={folder.approveAgain}
              locked={locked}
              rowKey={rowKey}
              onIntent={onIntent}
            />
          )}
          <ActionMenu
            name={folder.moreName}
            actions={[folder.revoke]}
            locked={locked}
            rowKey={rowKey}
            onIntent={onIntent}
          />
        </>
      }
    />
  );
});

const GrantRowView = memo(function GrantRowView({
  grant,
  locked,
  rowKey,
  onIntent,
}: RowControls & { readonly grant: SharedContextPage.GrantRow }) {
  return (
    <SharedContextRow
      virtualize="compact"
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
            locked={locked}
            rowKey={rowKey}
            onIntent={onIntent}
          />
        )
      }
    />
  );
});

export const ImportsSection = memo(function ImportsSection({
  imports,
  onPage,
  onRetry,
  busy,
  onIntent,
}: SectionControls & {
  readonly imports: SharedContextPage.Imports;
  readonly onPage: (after: ImportGrantId | null) => void;
  readonly onRetry: () => void;
}) {
  return (
    <SettingsSection
      id={SECTION_IDS.imports}
      title={imports.title}
      headerAction={
        <FolderMenu
          actions={imports.addFolder}
          locked={rowLocked(busy, "imports:add")}
          rowKey="imports:add"
          onIntent={onIntent}
        />
      }
    >
      {imports.empty === null ? null : (
        <SharedContextRow title={imports.empty} description={imports.meaning} />
      )}
      {imports.addFolderHint === null ? null : <Note>{imports.addFolderHint}</Note>}
      {imports.folders.map((folder) => {
        const key = `folder:${folder.key}`;
        return (
          <FolderRowView
            key={folder.key}
            folder={folder}
            locked={rowLocked(busy, key)}
            rowKey={key}
            onIntent={onIntent}
          />
        );
      })}
      {imports.list.kind !== "loaded" ? (
        <ListLoadRow list={imports.list} onRetry={onRetry} />
      ) : (
        imports.grants.map((grant) => {
          const key = `grant:${grant.key}`;
          return (
            <GrantRowView
              key={grant.key}
              grant={grant}
              locked={rowLocked(busy, key)}
              rowKey={key}
              onIntent={onIntent}
            />
          );
        })
      )}
      <Paging paging={imports.paging} busy={dialogLocked(busy)} onPage={onPage} />
      <Note>{imports.detectionLimit}</Note>
    </SettingsSection>
  );
});

const RunRowView = memo(function RunRowView({
  run,
  locked,
  rowKey,
  onIntent,
}: RowControls & { readonly run: SharedContextPage.RunRow }) {
  return (
    <SharedContextRow
      virtualize="compact"
      title={run.title}
      description={run.detail}
      status={<StatusBadge status={run.status} />}
      control={
        <RowButton
          action={run.outcomes}
          variant="ghost-muted"
          locked={locked}
          rowKey={rowKey}
          onIntent={onIntent}
        />
      }
    />
  );
});

export const DayDreamSection = memo(function DayDreamSection({
  dayDream,
  checking,
  onCheckModels,
  busy,
  onIntent,
}: SectionControls & {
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
  const statusRowLocked = rowLocked(busy, "day-dream:status");
  return (
    <SettingsSection id={SECTION_IDS.dayDream} title={dayDream.title}>
      <SharedContextRow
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
              <IntentButton
                intent={dayDream.runNow}
                locked={statusRowLocked}
                rowKey="day-dream:status"
                onIntent={onIntent}
              />
            )}
            {toggle === null ? (
              <Switch checked={status.enabled} disabled aria-label={dayDream.title} />
            ) : (
              <ToggleSwitch
                toggle={{ checked: status.enabled, name: dayDream.title, intent: toggle }}
                locked={statusRowLocked}
                rowKey="day-dream:status"
                onIntent={onIntent}
              />
            )}
          </>
        }
      />
      <SharedContextRow
        title={dayDream.schedule}
        control={
          <IntentButton
            intent={dayDream.edit}
            locked={rowLocked(busy, "day-dream:schedule")}
            rowKey="day-dream:schedule"
            onIntent={onIntent}
          />
        }
      />
      <SharedContextRow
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
            disabled={rowLocked(busy, "day-dream:models") || checking || check.blocked !== null}
            aria-busy={checking}
            onClick={(event) => onCheckModels(event.currentTarget)}
          >
            {check.label}
          </Button>
        }
      />
      {dayDream.due === null ? null : <Note>{dayDream.due}</Note>}
      {dayDream.runs.map((run) => {
        const key = `run:${run.key}`;
        return (
          <RunRowView
            key={run.key}
            run={run}
            locked={rowLocked(busy, key)}
            rowKey={key}
            onIntent={onIntent}
          />
        );
      })}
      {dayDream.olderRuns === null ? null : <Note>{dayDream.olderRuns}</Note>}
    </SettingsSection>
  );
});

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

const EnvironmentRowView = memo(function EnvironmentRowView({
  row,
  isChecking,
  locked,
  rowKey,
  onCheck,
  onClearHeld,
  onIntent,
}: RowControls & {
  readonly row: SharedContextPage.EnvironmentRow;
  readonly isChecking: boolean;
  readonly onCheck: (target: SharedContextFlow.CheckTarget, opener: HTMLElement) => void;
  readonly onClearHeld: (environmentId: EnvironmentId, opener: HTMLElement) => void;
}) {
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
    <SharedContextRow
      title={
        <span className="flex flex-wrap items-center gap-1.5">
          {row.name}
          <StatusBadge status={row.status} />
          <StatusBadge status={row.connection} />
        </span>
      }
      description={row.detail}
      status={
        isChecking ? (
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
            <RowButton
              key={action.name}
              action={action}
              locked={locked}
              rowKey={rowKey}
              onIntent={onIntent}
            />
          ))}
          {clear === null ? null : (
            <Button
              size="xs"
              variant="destructive-outline"
              aria-label={clear.name}
              disabled={locked || clear.blocked !== null}
              onClick={(event) => onClearHeld(row.key, event.currentTarget)}
            >
              {clear.label}
            </Button>
          )}
          <Button
            size="xs"
            variant="ghost-muted"
            aria-label={check.name}
            aria-busy={isChecking}
            disabled={locked || isChecking || check.kind === "blocked"}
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
});

export const EnvironmentsSection = memo(function EnvironmentsSection({
  environments,
  checking,
  onCheck,
  onClearHeld,
  busy,
  onIntent,
}: SectionControls & {
  readonly environments: SharedContextPage.Environments;
  readonly checking: ReadonlySet<EnvironmentId>;
  readonly onCheck: (target: SharedContextFlow.CheckTarget, opener: HTMLElement) => void;
  readonly onClearHeld: (environmentId: EnvironmentId, opener: HTMLElement) => void;
}) {
  return (
    <SettingsSection id={SECTION_IDS.environments} title={environments.title}>
      {environments.empty === null ? null : <SharedContextRow title={environments.empty} />}
      {environments.rows.map((row) => {
        const key = `environment:${row.key}`;
        return (
          <EnvironmentRowView
            key={row.key}
            row={row}
            isChecking={checking.has(row.key)}
            locked={rowLocked(busy, key)}
            rowKey={key}
            onCheck={onCheck}
            onClearHeld={onClearHeld}
            onIntent={onIntent}
          />
        );
      })}
      <Note>{environments.meaning}</Note>
    </SettingsSection>
  );
});

const SuppressionRowView = memo(function SuppressionRowView({
  row,
  locked,
  rowKey,
  onIntent,
}: RowControls & { readonly row: SharedContextPage.SuppressionRow }) {
  return (
    <SharedContextRow
      virtualize="compact"
      title={row.title}
      description={row.detail}
      status={<StatusBadge status={row.status} />}
      control={
        <>
          <RowButton
            action={row.view}
            variant="ghost-muted"
            locked={locked}
            rowKey={rowKey}
            onIntent={onIntent}
          />
          {row.undo === null ? null : (
            <RowButton action={row.undo} locked={locked} rowKey={rowKey} onIntent={onIntent} />
          )}
        </>
      }
    />
  );
});

const ExcludedThreadRowView = memo(function ExcludedThreadRowView({
  row,
  locked,
  rowKey,
  onIntent,
}: RowControls & { readonly row: SharedContextPage.ExcludedThreadRow }) {
  return (
    <SharedContextRow
      virtualize="compact"
      title={row.title}
      description={row.detail}
      status={<StatusBadge status={row.status} />}
      control={
        row.enable === null ? null : (
          <RowButton action={row.enable} locked={locked} rowKey={rowKey} onIntent={onIntent} />
        )
      }
    />
  );
});

const DeletionRowView = memo(function DeletionRowView({
  row,
}: {
  readonly row: SharedContextPage.DeletionRow;
}) {
  return (
    <SharedContextRow
      virtualize="compact"
      title={row.scope}
      status={<StatusBadge status={row.status} />}
    />
  );
});

export const HistorySection = memo(function HistorySection({
  history,
  openRequest = 0,
  suppressionPagesSupported,
  suppressionsOpen,
  omittedSuppressions,
  pagedSuppressions,
  suppressionsList,
  suppressionsPaging,
  onShowOlderSuppressions,
  onSuppressionsPage,
  onRetrySuppressions,
  busy,
  onIntent,
}: SectionControls & {
  readonly history: SharedContextPage.History;
  readonly openRequest?: number;
  readonly suppressionPagesSupported: boolean;
  readonly suppressionsOpen: boolean;
  readonly omittedSuppressions: number;
  readonly pagedSuppressions: ReadonlyArray<SharedContextPage.SuppressionRow> | null;
  readonly suppressionsList: SharedContextPage.ListView;
  readonly suppressionsPaging: SharedContextPage.Paging<SuppressionId> | null;
  readonly onShowOlderSuppressions: () => void;
  readonly onSuppressionsPage: (after: SuppressionId | null) => void;
  readonly onRetrySuppressions: () => void;
}) {
  const gt = useGT();
  const showPaged = suppressionPagesSupported && suppressionsOpen;
  const shownSuppressions = showPaged ? (pagedSuppressions ?? []) : history.suppressions;
  const showOlderButton = suppressionPagesSupported && !suppressionsOpen && omittedSuppressions > 0;

  return (
    <FoldedSettingsSection
      id={SECTION_IDS.history}
      title={history.title}
      summary={history.summary}
      openRequest={openRequest}
    >
      {history.excludedThreads.map((row) => {
        const key = `excluded-thread:${row.key}`;
        return (
          <ExcludedThreadRowView
            key={row.key}
            row={row}
            locked={rowLocked(busy, key)}
            rowKey={key}
            onIntent={onIntent}
          />
        );
      })}
      {showPaged && suppressionsList.kind !== "loaded" ? (
        <ListLoadRow list={suppressionsList} onRetry={onRetrySuppressions} />
      ) : (
        <>
          {showPaged && shownSuppressions.length === 0 ? (
            <SharedContextRow title={gt`No forgotten memories on this page.`} />
          ) : (
            shownSuppressions.map((row) => {
              const key = `suppression:${row.key}`;
              return (
                <SuppressionRowView
                  key={row.key}
                  row={row}
                  locked={rowLocked(busy, key)}
                  rowKey={key}
                  onIntent={onIntent}
                />
              );
            })
          )}
          {showOlderButton ? (
            <SharedContextRow
              title={gt`${plural(
                { count: omittedSuppressions },
                {
                  one: part`${{ count: omittedSuppressions }} older forgotten memory is not shown.`,
                  other: part`${{ count: omittedSuppressions }} older forgotten memories are not shown.`,
                },
              )}`}
              control={
                <Button size="xs" variant="outline" onClick={onShowOlderSuppressions}>
                  <T>Show older suppressions</T>
                </Button>
              }
            />
          ) : null}
          {showPaged ? (
            <Paging
              paging={suppressionsPaging}
              busy={dialogLocked(busy)}
              onPage={onSuppressionsPage}
            />
          ) : null}
        </>
      )}
      {history.deletions.map((row) => (
        <DeletionRowView key={row.key} row={row} />
      ))}
      {history.moreDeletions === null ? null : <Note>{history.moreDeletions}</Note>}
      <SharedContextRow
        title={history.deleteArchive.label}
        description={history.deleteArchiveDetail}
        control={
          <IntentButton
            intent={history.deleteArchive}
            locked={rowLocked(busy, "history:delete-archive")}
            rowKey="history:delete-archive"
            onIntent={onIntent}
          />
        }
      />
    </FoldedSettingsSection>
  );
});
