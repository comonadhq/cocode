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
import { part, plural, T, useGT, Var } from "gt-react-native";
import { memo, type ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { ControlPill } from "../../../components/ui/ControlPill";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { Progress } from "../../../components/ui/Progress";
import { RowPressable } from "../../../components/ui/RowPressable";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";
import { ThemedSwitch } from "../../../components/ui/ThemedSwitch";
import { cn } from "../../../lib/cn";
import { MOBILE_SHAPE } from "../../../lib/designTokens";
import {
  DetailRow,
  IntentPill,
  LiveNote,
  MoreMenu,
  PagingRow,
  StatusLabel,
  ToggleSwitch,
} from "./SharedContextRows";
import {
  MOBILE_LOCK_POLICY,
  mobileRecordSwipe,
  mobileRequestSwipe,
  type Controls,
  type MobileSectionBatchBar,
  type RetryListTarget,
  type SharedContextListItem,
} from "./screenState";
import {
  SharedContextSwipeableRow,
  type SharedContextSwipeAction,
} from "./SharedContextSwipeableRow";

const GROUP_RADIUS =
  Platform.OS === "android" ? MOBILE_SHAPE.group.android : MOBILE_SHAPE.group.ios;

const GroupedCardRow = memo(function GroupedCardRow(props: {
  readonly isFirst: boolean;
  readonly isLast: boolean;
  readonly children: ReactNode;
}) {
  return (
    <View
      className="overflow-hidden border-continuous bg-grouped-card"
      style={{
        borderTopLeftRadius: props.isFirst ? GROUP_RADIUS : 0,
        borderTopRightRadius: props.isFirst ? GROUP_RADIUS : 0,
        borderBottomLeftRadius: props.isLast ? GROUP_RADIUS : 0,
        borderBottomRightRadius: props.isLast ? GROUP_RADIUS : 0,
      }}
    >
      {props.children}
    </View>
  );
});

export const SharedContextSectionHeader = memo(function SharedContextSectionHeader(props: {
  readonly title?: string;
  readonly isFirstSection: boolean;
}) {
  if (!props.title) return <View className={props.isFirstSection ? "pt-4" : "pt-6"} />;
  return (
    <View className={cn("pb-2", props.isFirstSection ? "pt-4" : "pt-6")}>
      <View className={Platform.OS === "android" ? "px-4" : "px-2"}>
        <AppText textRole="footnote" className="font-cocode-medium text-foreground-muted">
          {props.title}
        </AppText>
      </View>
    </View>
  );
});

export const SharedContextSectionFooter = memo(function SharedContextSectionFooter(props: {
  readonly footer?: string;
}) {
  if (!props.footer) return null;
  return (
    <AppText textRole="footnote" className="px-4 pt-2 text-foreground-muted">
      {props.footer}
    </AppText>
  );
});

const Chevron = memo(function Chevron({ open }: { readonly open: boolean }) {
  return (
    <SymbolView
      name={open ? "chevron.up" : "chevron.down"}
      size={14}
      tintColorClassName="accent-chevron"
      type="monochrome"
      weight="semibold"
    />
  );
});

const ActionRow = memo(function ActionRow(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly separated: boolean;
  readonly onPress: () => void;
}) {
  return (
    <View className={props.separated ? "border-t border-border-subtle" : undefined}>
      <ListActionRow
        icon="plus"
        label={props.label}
        disabled={props.disabled}
        onPress={props.onPress}
      />
    </View>
  );
});

const ListLoadRow = memo(function ListLoadRow(props: {
  readonly list: Exclude<SharedContextPage.ListView, { readonly kind: "loaded" }>;
  readonly separated: boolean;
  readonly onRetry: () => void;
}) {
  return props.list.kind === "loading" ? (
    <DetailRow separated={props.separated} title={props.list.title} />
  ) : (
    <DetailRow
      live
      separated={props.separated}
      title={props.list.title}
      description={props.list.detail}
    >
      <Button label={props.list.retry} onPress={props.onRetry} />
    </DetailRow>
  );
});

const UsageMeter = memo(function UsageMeter(props: {
  readonly amount: SharedContextPage.UsageAmount;
  readonly label: string;
}) {
  return (
    <View className="w-full gap-1.5">
      {props.amount.kind === "limited" ? (
        <Progress
          className="w-full"
          value={props.amount.usedBytes / props.amount.limitBytes}
          label={props.label}
        />
      ) : null}
      <StatusLabel status={{ label: props.amount.text, tone: props.amount.tone }} />
    </View>
  );
});

const LocalCheckRow = memo(function LocalCheckRow(props: {
  readonly local: Extract<SharedContextPage.LocalCheck, { readonly kind: "checked" }>;
  readonly clear: SharedContextFlow.Intent | null;
  readonly disabled: boolean;
  readonly onIntent: (intent: SharedContextFlow.Intent) => void;
}) {
  const clearHeld = props.local.clearHeld;
  return (
    <DetailRow
      nested
      title={props.local.status.label}
      description={props.local.detail}
      notes={[
        ...props.local.notes.map((item) => item.text),
        clearHeld?.blocked ?? null,
        props.local.time,
      ]}
    >
      {clearHeld === null ? null : (
        <Button
          label={clearHeld.label}
          accessibilityLabel={clearHeld.name}
          tone="danger"
          disabled={props.disabled || props.clear === null || clearHeld.blocked !== null}
          onPress={() => {
            if (props.clear !== null) props.onIntent(props.clear);
          }}
        />
      )}
    </DetailRow>
  );
});

export function itemRowKey(item: SharedContextListItem): string | null {
  switch (item.kind) {
    case "attention-batch-bar":
      return "attention:batch";
    case "records-batch-bar":
      return "records:batch";
    case "pending-batch":
      return `batch:${item.entry.idempotencyKey}`;
    case "summary-coverage":
      return "summary:coverage";
    case "summary-capture":
      return "summary:capture";
    case "summary-usage":
      return "summary:usage";
    case "attention-request":
      return `attention:${item.request.key}`;
    case "record-row":
      return `records:${item.row.key}`;
    case "project-row":
      return `projects:${item.project.key}`;
    case "link-row":
      return `links:${item.link.key}`;
    case "destination-row":
      return `destinations:${item.row.key}`;
    case "import-folder":
      return `imports:folder:${item.folder.key}`;
    case "import-grant":
      return `imports:grant:${item.grant.key}`;
    case "day-dream-status":
      return "day-dream:status";
    case "day-dream-schedule":
      return "day-dream:schedule";
    case "day-dream-run":
      return `day-dream:run:${item.run.key}`;
    case "environment-row":
      return `environments:${item.row.key}`;
    case "history-excluded-thread":
      return `history:excluded-thread:${item.row.key}`;
    case "history-suppression":
      return `history:${item.row.key}`;
    case "history-delete-archive":
      return "history:delete-archive";
    case "action":
      return item.rowKey;
    case "attention-review":
    case "records-filter":
    case "records-filter-failed":
    case "records-paging":
    case "destinations-toggle":
    case "destinations-chooser":
    case "imports-disclosure":
    case "imports-paging":
    case "day-dream-models":
    case "history-toggle":
    case "history-show-older-suppressions":
    case "suppressions-paging":
    case "history-deletion":
    case "list-load":
    case "empty":
      return null;
    default: {
      const unhandled: never = item;
      return unhandled;
    }
  }
}

export interface SharedContextRowCallbacks {
  readonly onIntent: (intent: SharedContextFlow.Intent, rowKey: string) => void;
  readonly onFilter: (filter: SharedContextPage.RecordFilter) => void;
  readonly onRetryFilter: () => void;
  readonly onRetryList: (target: RetryListTarget) => void;
  readonly onRecordsPage: (after: RecordId | null) => void;
  readonly onImportsPage: (after: ImportGrantId | null) => void;
  readonly onSuppressionsPage: (after: SuppressionId | null) => void;
  readonly onToggleDestinations: () => void;
  readonly onToggleImports: () => void;
  readonly onToggleHistory: () => void;
  readonly onShowOlderSuppressions: () => void;
  readonly onCheckModels: () => void;
  readonly onCheckEnvironment: (target: SharedContextFlow.CheckTarget) => void;
  readonly clearHeld: (environmentId: EnvironmentId) => SharedContextFlow.Intent | null;
  readonly renderDestinationChooser: () => ReactNode;
  readonly onToggleSelectRecordsMode: () => void;
  readonly onSelectAllRecords: () => void;
  readonly onClearRecords: () => void;
  readonly onToggleRecord: (id: RecordId) => void;
  readonly onRecordBatchAction: (action: SharedContextBatch.BatchToolbarAction<RecordId>) => void;
  readonly onToggleSelectRequestsMode: () => void;
  readonly onSelectAllRequests: () => void;
  readonly onClearRequests: () => void;
  readonly onToggleRequest: (id: ControlRequestId) => void;
  readonly onRequestBatchAction: (
    action: SharedContextBatch.BatchToolbarAction<ControlRequestId>,
  ) => void;
  readonly onRetryPendingBatch: (entry: SharedContextAccount.PendingBatchEntry) => void;
}

export function rowLockFlags(
  controls: Controls,
  rowKey: string | null,
): { readonly busy: boolean; readonly disabled: boolean } {
  if (rowKey === null) return { busy: false, disabled: false };
  const locked = SharedContextAccountCache.flowControlLocked(
    MOBILE_LOCK_POLICY,
    controls.busy,
    rowKey,
  );
  const busy =
    SharedContextAccountCache.isRowBusy(controls.busy, rowKey) ||
    controls.activeSheetRow === rowKey;
  return { busy, disabled: locked || busy };
}

function SelectionCheck(props: {
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: props.selected, disabled: props.disabled }}
      accessibilityLabel={props.accessibilityLabel}
      disabled={props.disabled}
      onPress={props.onPress}
      hitSlop={8}
      className="h-7 w-7 items-center justify-center"
    >
      <SymbolView
        name={props.selected ? "checkmark.circle.fill" : "circle"}
        size={22}
        type="monochrome"
        tintColorClassName={props.selected ? "accent-primary" : "accent-icon-subtle"}
      />
    </Pressable>
  );
}

function BatchBarRow<Key extends string>(props: {
  readonly batch: MobileSectionBatchBar<Key>;
  readonly separated: boolean;
  readonly disabled: boolean;
  readonly onToggleMode: () => void;
  readonly onSelectAll: () => void;
  readonly onClear: () => void;
  readonly onAction: (action: SharedContextBatch.BatchToolbarAction<Key>) => void;
}) {
  const { batch, separated, disabled } = props;
  const gt = useGT();
  const maxSelectable = Math.min(batch.selectableCount, BATCH_CONTROL_ITEM_LIMIT);
  const atCap =
    batch.selectedCount >= BATCH_CONTROL_ITEM_LIMIT &&
    batch.selectableCount > BATCH_CONTROL_ITEM_LIMIT;
  return (
    <View className={cn("gap-2 px-4 py-3", separated && "border-t border-border-subtle")}>
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        {batch.selecting ? (
          <AppText textRole="footnote" className="font-cocode-medium text-foreground">
            {atCap ? (
              <T>
                <Var>{batch.selectedCount}</Var> selected (max <Var>{BATCH_CONTROL_ITEM_LIMIT}</Var>
                )
              </T>
            ) : (
              <T>
                <Var>{batch.selectedCount}</Var> selected
              </T>
            )}
          </AppText>
        ) : (
          <AppText textRole="footnote" className="text-foreground-muted">
            <T>Swipe rows or select in bulk</T>
          </AppText>
        )}
        <View className="flex-row flex-wrap items-center gap-2">
          {!batch.selecting || batch.selectedCount < maxSelectable ? (
            <ControlPill
              variant="pill"
              label={gt`Select all`}
              disabled={disabled}
              onPress={props.onSelectAll}
            />
          ) : null}
          {batch.selecting && batch.selectedCount > 0 ? (
            <ControlPill
              variant="pill"
              label={gt`Clear`}
              disabled={disabled}
              onPress={props.onClear}
            />
          ) : null}
          <ControlPill
            variant="pill"
            label={batch.selecting ? gt`Done` : gt`Select`}
            disabled={disabled}
            onPress={props.onToggleMode}
          />
        </View>
      </View>
      {batch.selecting && batch.actions.length > 0 ? (
        <View className="flex-row flex-wrap gap-2">
          {batch.actions.map((action, index) => (
            <Button
              key={action.key}
              label={action.label}
              tone={action.destructive ? "danger" : index === 0 ? "primary" : "secondary"}
              disabled={disabled || batch.selectedCount === 0}
              onPress={() => props.onAction(action)}
            />
          ))}
        </View>
      ) : null}
      {batch.selecting && batch.note ? (
        <AppText textRole="footnote" className="text-foreground-muted">
          {batch.note}
        </AppText>
      ) : null}
    </View>
  );
}

export const SharedContextListRow = memo(function SharedContextListRow(props: {
  readonly item: SharedContextListItem;
  readonly isFirst: boolean;
  readonly isLast: boolean;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly checkingEnvironment: boolean;
  readonly selecting?: boolean;
  readonly selectable?: boolean;
  readonly selected?: boolean;
  readonly callbacks: SharedContextRowCallbacks;
}) {
  const {
    item,
    isFirst,
    isLast,
    busy,
    disabled,
    checkingEnvironment,
    selecting = false,
    selectable = false,
    selected = false,
    callbacks,
  } = props;
  const gt = useGT();
  const separated = !isFirst;
  const rowKey = itemRowKey(item);
  const fire = (intent: SharedContextFlow.Intent) => {
    if (rowKey !== null) callbacks.onIntent(intent, rowKey);
  };

  let content: ReactNode;
  switch (item.kind) {
    case "attention-batch-bar":
      content = (
        <BatchBarRow
          batch={item.batch}
          separated={separated}
          disabled={disabled}
          onToggleMode={callbacks.onToggleSelectRequestsMode}
          onSelectAll={callbacks.onSelectAllRequests}
          onClear={callbacks.onClearRequests}
          onAction={callbacks.onRequestBatchAction}
        />
      );
      break;
    case "records-batch-bar":
      content = (
        <BatchBarRow
          batch={item.batch}
          separated={separated}
          disabled={disabled}
          onToggleMode={callbacks.onToggleSelectRecordsMode}
          onSelectAll={callbacks.onSelectAllRecords}
          onClear={callbacks.onClearRecords}
          onAction={callbacks.onRecordBatchAction}
        />
      );
      break;
    case "pending-batch":
      content = (
        <DetailRow
          live
          separated={separated}
          title={gt`Unconfirmed batch action`}
          description={
            !item.canRetry
              ? gt`An earlier batch action could not be confirmed after a relay change. Retry once batch actions are available again.`
              : item.entry.unresolvedDowngrade
                ? gt`Batch actions are available again. Retry to confirm the earlier outcome.`
                : gt`An earlier batch action did not receive a reply. Retry to confirm or finish it.`
          }
        >
          {item.canRetry ? (
            <Button
              label={gt`Retry batch`}
              disabled={disabled}
              onPress={() => callbacks.onRetryPendingBatch(item.entry)}
            />
          ) : null}
        </DetailRow>
      );
      break;
    case "summary-coverage":
      content = (
        <DetailRow
          separated={separated}
          title={item.coverage.label}
          description={item.coverage.detail}
        >
          {item.coverage.next === null ? null : (
            <IntentPill intent={item.coverage.next} primary disabled={disabled} onIntent={fire} />
          )}
        </DetailRow>
      );
      break;
    case "summary-capture":
      content = (
        <DetailRow
          separated={separated}
          title={item.capture.title}
          description={item.capture.meaning}
          status={item.capture.status}
          accessory={<ToggleSwitch toggle={item.capture} disabled={disabled} onIntent={fire} />}
        />
      );
      break;
    case "summary-usage":
      content = (
        <DetailRow
          separated={separated}
          title={item.usage.title}
          description={item.usage.detail}
          status={item.usage.status}
        >
          <UsageMeter amount={item.usage.amount} label={item.usage.name} />
          <IntentPill intent={item.changeLimit} disabled={disabled} onIntent={fire} />
        </DetailRow>
      );
      break;
    case "attention-request": {
      const swipe = mobileRequestSwipe(item.request, disabled, selecting);
      const approveAction = swipe?.approve ?? null;
      const rightAction: SharedContextSwipeAction | null =
        approveAction !== null
          ? {
              label: approveAction.intent.label,
              accessibilityLabel: approveAction.name,
              tone: "accept",
              onTrigger: () => fire(approveAction.intent),
            }
          : null;
      const leftAction: SharedContextSwipeAction | null =
        swipe !== null
          ? {
              label: swipe.reject.intent.label,
              accessibilityLabel: swipe.reject.name,
              tone: "dismiss",
              onTrigger: () => fire(swipe.reject.intent),
            }
          : null;
      const rowContent = (
        <DetailRow
          separated={separated}
          title={item.request.title}
          description={item.request.description}
          notes={[item.request.proposer, item.request.review?.blocked ?? null]}
          leading={
            selecting && selectable ? (
              <SelectionCheck
                selected={selected}
                disabled={disabled}
                accessibilityLabel={gt`Select request: ${{ title: item.request.title }}`}
                onPress={() => callbacks.onToggleRequest(item.request.key)}
              />
            ) : undefined
          }
        >
          {item.request.review === null ? null : (
            <IntentPill
              intent={item.request.review.intent}
              name={item.request.review.name}
              primary
              disabled={disabled || item.request.review.blocked !== null}
              onIntent={fire}
            />
          )}
          {item.request.approve === null ? null : (
            <IntentPill
              intent={item.request.approve.intent}
              name={item.request.approve.name}
              primary
              disabled={disabled}
              onIntent={fire}
            />
          )}
          <IntentPill
            intent={item.request.reject.intent}
            name={item.request.reject.name}
            disabled={disabled}
            onIntent={fire}
          />
        </DetailRow>
      );
      content = (
        <SharedContextSwipeableRow
          enabled={!disabled && !selecting}
          rightSwipeAction={rightAction}
          leftSwipeAction={leftAction}
        >
          {rowContent}
        </SharedContextSwipeableRow>
      );
      break;
    }
    case "attention-review":
      content = (
        <DetailRow separated={separated} title={item.review.label}>
          <ControlPill
            variant="pill"
            label={item.review.action}
            accessibilityLabel={`${item.review.action}: ${item.review.label}`}
            onPress={() => callbacks.onFilter(item.review.filter)}
          />
        </DetailRow>
      );
      break;
    case "records-filter":
      content = (
        <View className="gap-2 px-4 py-3">
          <SegmentedControl
            variant="card"
            options={item.records.filters.map((filter) => ({
              value: filter.value,
              label: filter.count === null ? filter.label : `${filter.label} (${filter.count})`,
            }))}
            selected={item.records.filter}
            onSelect={(next) => {
              if (next !== item.requested) callbacks.onFilter(next);
            }}
          />
          {item.filterState.kind === "loading" ? <LiveNote text={item.loadingText} /> : null}
        </View>
      );
      break;
    case "records-filter-failed":
      content = (
        <DetailRow live separated={separated} title={SharedContextPage.LABELS.filterFailed}>
          <Button label={item.retryLabel} onPress={callbacks.onRetryFilter} />
        </DetailRow>
      );
      break;
    case "record-row": {
      const swipe = mobileRecordSwipe(item.row, disabled, selecting);
      const rightAction: SharedContextSwipeAction | null =
        swipe !== null
          ? {
              label: swipe.accept.intent.label,
              accessibilityLabel: swipe.accept.name,
              tone: "accept",
              onTrigger: () => fire(swipe.accept.intent),
            }
          : null;
      const leftAction: SharedContextSwipeAction | null =
        swipe !== null
          ? {
              label: swipe.dismiss.intent.label,
              accessibilityLabel: swipe.dismiss.name,
              tone: "dismiss",
              onTrigger: () => fire(swipe.dismiss.intent),
            }
          : null;
      const rowContent = (
        <DetailRow
          separated={separated}
          title={item.row.text}
          status={{ label: item.row.kindLabel, tone: item.row.tone }}
          notes={[
            item.row.scopeLabel,
            item.row.currentMemory?.kind === "loaded"
              ? `${SharedContextPage.LABELS.currentMemory}: ${item.row.currentMemory.text}`
              : (item.row.currentMemory?.text ?? null),
            item.row.provenance,
          ]}
          leading={
            selecting && selectable ? (
              <SelectionCheck
                selected={selected}
                disabled={disabled}
                accessibilityLabel={gt`Select: ${{ text: item.row.text }}`}
                onPress={() => callbacks.onToggleRecord(item.row.key)}
              />
            ) : undefined
          }
          accessory={
            item.row.more.length === 0 ? null : (
              <MoreMenu
                name={item.row.moreName}
                actions={item.row.more}
                disabled={disabled}
                onIntent={fire}
              />
            )
          }
        >
          {item.row.decisions.length === 0
            ? null
            : item.row.decisions.map((action, index) => (
                <IntentPill
                  key={action.name}
                  intent={action.intent}
                  name={action.name}
                  primary={index === 0}
                  disabled={disabled}
                  onIntent={fire}
                />
              ))}
        </DetailRow>
      );
      content = (
        <SharedContextSwipeableRow
          enabled={!disabled && !selecting}
          rightSwipeAction={rightAction}
          leftSwipeAction={leftAction}
        >
          {rowContent}
        </SharedContextSwipeableRow>
      );
      break;
    }
    case "records-paging":
      content = (
        <PagingRow
          paging={item.paging}
          disabled={item.disabled}
          onFirst={() => callbacks.onRecordsPage(null)}
          onNext={() => {
            if (item.paging.next) callbacks.onRecordsPage(item.paging.next.after);
          }}
        />
      );
      break;
    case "project-row":
      content = (
        <DetailRow
          separated={separated}
          title={item.project.name}
          description={item.project.summary}
          accessory={
            <MoreMenu
              name={item.project.moreName}
              actions={[item.project.deleteHistory]}
              disabled={disabled}
              onIntent={fire}
            />
          }
        >
          <IntentPill
            intent={item.project.addMemory.intent}
            name={item.project.addMemory.name}
            disabled={disabled}
            onIntent={fire}
          />
          {item.project.rename === null ? null : (
            <IntentPill
              intent={item.project.rename.intent}
              name={item.project.rename.name}
              disabled={disabled}
              onIntent={fire}
            />
          )}
        </DetailRow>
      );
      break;
    case "link-row":
      content =
        item.link.state !== "active" ? (
          <DetailRow
            separated
            nested
            title={item.link.checkout}
            status={item.link.status}
            notes={[item.link.environment, item.link.path, item.link.detail]}
          />
        ) : (
          <DetailRow
            separated
            nested
            title={item.link.checkout}
            status={item.link.status}
            notes={[
              item.link.environment,
              item.link.path,
              item.link.workScope.label,
              item.link.detail,
            ]}
            accessory={
              <ToggleSwitch toggle={item.link.capture} disabled={disabled} onIntent={fire} />
            }
          >
            <IntentPill
              intent={item.link.workScope.choose.intent}
              name={item.link.workScope.choose.name}
              disabled={disabled}
              onIntent={fire}
            />
            {item.link.workScope.clear === null ? null : (
              <IntentPill
                intent={item.link.workScope.clear.intent}
                name={item.link.workScope.clear.name}
                disabled={disabled}
                onIntent={fire}
              />
            )}
            <IntentPill
              intent={item.link.unlink.intent}
              name={item.link.unlink.name}
              disabled={disabled}
              onIntent={fire}
            />
          </DetailRow>
        );
      break;
    case "destination-row":
      content = (
        <DetailRow
          separated={separated}
          title={item.row.label}
          status={item.row.status}
          notes={[item.row.kindLabel, item.row.environment]}
          accessory={<ToggleSwitch toggle={item.row.sharing} disabled={disabled} onIntent={fire} />}
        />
      );
      break;
    case "destinations-toggle":
      content = (
        <View className={separated ? "border-t border-border-subtle" : undefined}>
          <RowPressable
            accessibilityRole="button"
            accessibilityLabel={item.label}
            accessibilityState={{ expanded: item.open }}
            onPress={callbacks.onToggleDestinations}
            className="bg-grouped-card"
          >
            <ListRowLayout
              icon="plus"
              label={item.label}
              accessory={<Chevron open={item.open} />}
            />
          </RowPressable>
        </View>
      );
      break;
    case "destinations-chooser":
      content = callbacks.renderDestinationChooser();
      break;
    case "import-folder":
      content = (
        <DetailRow
          separated={separated}
          title={item.folder.label}
          status={item.folder.status}
          notes={[
            item.folder.environment,
            item.folder.path,
            item.folder.source,
            item.folder.review?.blocked ?? null,
          ]}
        >
          {item.folder.review === null ? null : (
            <IntentPill
              intent={item.folder.review.intent}
              name={item.folder.review.name}
              primary
              disabled={disabled || item.folder.review.blocked !== null}
              onIntent={fire}
            />
          )}
          {item.folder.approveAgain === null ? null : (
            <IntentPill
              intent={item.folder.approveAgain.intent}
              name={item.folder.approveAgain.name}
              disabled={disabled}
              onIntent={fire}
            />
          )}
          {item.folder.revoke === null ? null : (
            <IntentPill
              intent={item.folder.revoke.intent}
              name={item.folder.revoke.name}
              disabled={disabled}
              onIntent={fire}
            />
          )}
        </DetailRow>
      );
      break;
    case "imports-disclosure":
      content = (
        <View className={separated ? "border-t border-border-subtle" : undefined}>
          <RowPressable
            accessibilityRole="button"
            accessibilityLabel={gt`Import approvals`}
            accessibilityState={{ expanded: item.open }}
            onPress={callbacks.onToggleImports}
            className="bg-grouped-card"
          >
            <ListRowLayout label={gt`Import approvals`} accessory={<Chevron open={item.open} />} />
          </RowPressable>
        </View>
      );
      break;
    case "import-grant":
      content = (
        <DetailRow
          separated={separated}
          title={item.grant.project}
          description={item.grant.detail}
          status={item.grant.status}
          notes={[item.grant.retry?.blocked ?? null]}
        >
          {item.grant.retry === null ? null : (
            <IntentPill
              intent={item.grant.retry.intent}
              name={item.grant.retry.name}
              disabled={disabled || item.grant.retry.blocked !== null}
              onIntent={fire}
            />
          )}
        </DetailRow>
      );
      break;
    case "imports-paging":
      content = (
        <PagingRow
          paging={item.paging}
          disabled={item.disabled}
          onFirst={() => callbacks.onImportsPage(null)}
          onNext={() => {
            if (item.paging.next) callbacks.onImportsPage(item.paging.next.after);
          }}
        />
      );
      break;
    case "day-dream-status": {
      const toggle = item.dayDream.status.enabled ? item.dayDream.disable : item.dayDream.enable;
      content = (
        <DetailRow
          separated={separated}
          title={item.dayDream.status.label}
          description={item.dayDream.status.blocker}
          accessory={
            <ThemedSwitch
              accessibilityLabel={item.dayDream.title}
              accessibilityHint={item.dayDream.status.blocker ?? undefined}
              disabled={disabled || toggle === null}
              value={item.dayDream.status.enabled}
              onValueChange={() => {
                if (toggle !== null) fire(toggle);
              }}
            />
          }
        >
          {item.dayDream.running === null ? null : (
            <ControlPill variant="pill" label={item.dayDream.running} disabled />
          )}
          {item.dayDream.runNow === null ? null : (
            <IntentPill intent={item.dayDream.runNow} disabled={disabled} onIntent={fire} />
          )}
        </DetailRow>
      );
      break;
    }
    case "day-dream-schedule":
      content = (
        <DetailRow separated={separated} title={item.schedule}>
          <IntentPill intent={item.edit} disabled={disabled} onIntent={fire} />
        </DetailRow>
      );
      break;
    case "day-dream-models": {
      const models = item.dayDream.models;
      content = (
        <DetailRow
          separated={separated}
          title={
            item.running
              ? SharedContextPage.LABELS.checkingModels
              : models.kind === "unchecked"
                ? models.hint
                : SharedContextPage.LABELS.checkedModels
          }
          description={SharedContextPage.LABELS.dayDreamModel.mobile}
          notes={[
            item.dayDream.checkModels.blocked,
            ...(models.kind === "checked" ? models.rows.map((row) => row.text) : []),
            ...item.dayDream.checkModels.skipped.map((skip) => skip.reason),
          ]}
        >
          <ControlPill
            variant="primary"
            label={item.dayDream.checkModels.label}
            disabled={item.running || item.dayDream.checkModels.blocked !== null}
            onPress={callbacks.onCheckModels}
          />
        </DetailRow>
      );
      break;
    }
    case "day-dream-run":
      content = (
        <DetailRow
          separated={separated}
          title={item.run.title}
          description={item.run.detail}
          status={item.run.status}
        >
          <IntentPill
            intent={item.run.outcomes.intent}
            name={item.run.outcomes.name}
            disabled={disabled}
            onIntent={fire}
          />
        </DetailRow>
      );
      break;
    case "environment-row":
      content = (
        <View className={separated ? "border-t border-border-subtle" : undefined}>
          <DetailRow
            title={item.row.name}
            status={item.row.status}
            notes={[
              item.row.connection.label,
              item.row.detail,
              item.row.check.kind === "blocked" ? item.row.check.reason : null,
              item.row.local.kind === "failed" ? item.row.local.text : null,
              checkingEnvironment ? SharedContextPage.LABELS.checking : null,
            ]}
          >
            <ControlPill
              variant="pill"
              label={item.row.check.label}
              accessibilityLabel={item.row.check.name}
              disabled={busy || checkingEnvironment || item.row.check.kind === "blocked"}
              onPress={() => {
                if (item.row.check.kind === "ready")
                  callbacks.onCheckEnvironment(item.row.check.target);
              }}
            />
            {item.row.unlink.map((action) => (
              <IntentPill
                key={action.name}
                intent={action.intent}
                name={action.name}
                disabled={disabled}
                onIntent={fire}
              />
            ))}
          </DetailRow>
          {item.row.local.kind !== "checked" ? null : (
            <LocalCheckRow
              local={item.row.local}
              clear={callbacks.clearHeld(item.row.key)}
              disabled={disabled}
              onIntent={fire}
            />
          )}
        </View>
      );
      break;
    case "history-toggle":
      content = (
        <RowPressable
          accessibilityRole="button"
          accessibilityLabel={`${item.title}, ${item.summary}`}
          accessibilityState={{ expanded: item.open }}
          onPress={callbacks.onToggleHistory}
          className="bg-grouped-card"
        >
          <ListRowLayout
            label={item.title}
            description={item.summary}
            accessory={<Chevron open={item.open} />}
          />
        </RowPressable>
      );
      break;
    case "history-excluded-thread":
      content = (
        <DetailRow
          separated={separated}
          title={item.row.title}
          description={item.row.detail}
          status={item.row.status}
        >
          {item.row.enable === null ? null : (
            <IntentPill
              intent={item.row.enable.intent}
              name={item.row.enable.name}
              disabled={disabled}
              onIntent={fire}
            />
          )}
        </DetailRow>
      );
      break;
    case "history-suppression":
      content = (
        <DetailRow
          separated={separated}
          title={item.row.title}
          description={item.row.detail}
          status={item.row.status}
        >
          <IntentPill
            intent={item.row.view.intent}
            name={item.row.view.name}
            disabled={disabled}
            onIntent={fire}
          />
          {item.row.undo === null ? null : (
            <IntentPill
              intent={item.row.undo.intent}
              name={item.row.undo.name}
              disabled={disabled}
              onIntent={fire}
            />
          )}
        </DetailRow>
      );
      break;
    case "history-show-older-suppressions":
      content = (
        <DetailRow
          separated={separated}
          title={gt`${plural(
            { count: item.omittedCount },
            {
              one: part`${{ count: item.omittedCount }} older forgotten memory is not shown.`,
              other: part`${{ count: item.omittedCount }} older forgotten memories are not shown.`,
            },
          )}`}
        >
          <ControlPill
            variant="pill"
            label={gt`Show older suppressions`}
            onPress={callbacks.onShowOlderSuppressions}
          />
        </DetailRow>
      );
      break;
    case "suppressions-paging":
      content = (
        <PagingRow
          paging={item.paging}
          disabled={item.disabled}
          onFirst={() => callbacks.onSuppressionsPage(null)}
          onNext={() => {
            if (item.paging.next) callbacks.onSuppressionsPage(item.paging.next.after);
          }}
        />
      );
      break;
    case "history-deletion":
      content = <DetailRow separated={separated} title={item.row.scope} status={item.row.status} />;
      break;
    case "history-delete-archive":
      content = (
        <DetailRow separated={separated} title={item.deleteArchive.label} description={item.detail}>
          <Button
            label={item.deleteArchive.label}
            tone="danger"
            disabled={disabled}
            onPress={() => fire(item.deleteArchive)}
          />
        </DetailRow>
      );
      break;
    case "list-load":
      content = (
        <ListLoadRow
          list={item.list}
          separated={separated}
          onRetry={() => callbacks.onRetryList(item.retryTarget)}
        />
      );
      break;
    case "action":
      content = (
        <ActionRow
          label={item.intent.label}
          disabled={disabled}
          separated={separated}
          onPress={() => fire(item.intent)}
        />
      );
      break;
    case "empty":
      content = <DetailRow separated={separated} title={item.text} />;
      break;
    default: {
      const unhandled: never = item;
      content = unhandled;
    }
  }

  return (
    <GroupedCardRow isFirst={isFirst} isLast={isLast}>
      {content}
    </GroupedCardRow>
  );
});
