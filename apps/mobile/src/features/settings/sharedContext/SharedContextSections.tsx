import { SharedContextPage, type SharedContextFlow } from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts";
import type { ImportGrantId, RecordId } from "@cocode/contracts/sharedContext";
import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { ControlPill } from "../../../components/ui/ControlPill";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { Progress } from "../../../components/ui/Progress";
import { RowPressable } from "../../../components/ui/RowPressable";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";
import { ThemedSwitch } from "../../../components/ui/ThemedSwitch";
import { SettingsSection } from "../components/SettingsSection";
import {
  DetailRow,
  IntentPill,
  LiveNote,
  MoreMenu,
  PagingRow,
  StatusLabel,
  ToggleSwitch,
} from "./SharedContextRows";
import { filterStatus, rowControls, type Controls } from "./screenState";

function ActionRow(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <View className="border-t border-border-subtle">
      <ListActionRow
        icon="plus"
        label={props.label}
        disabled={props.disabled}
        onPress={props.onPress}
      />
    </View>
  );
}

function EmptyRow({ text, separated }: { readonly text: string; readonly separated?: boolean }) {
  return <DetailRow title={text} separated={separated} />;
}

function ListLoadRow({
  list,
  onRetry,
}: {
  readonly list: Exclude<SharedContextPage.ListView, { readonly kind: "loaded" }>;
  readonly onRetry: () => void;
}) {
  return list.kind === "loading" ? (
    <DetailRow separated title={list.title} />
  ) : (
    <DetailRow live separated title={list.title} description={list.detail}>
      <Button label={list.retry} onPress={onRetry} />
    </DetailRow>
  );
}

function UsageMeter({
  amount,
  label,
}: {
  readonly amount: SharedContextPage.UsageAmount;
  readonly label: string;
}) {
  return (
    <View className="w-full gap-1.5">
      {amount.kind === "limited" ? (
        <Progress className="w-full" value={amount.usedBytes / amount.limitBytes} label={label} />
      ) : null}
      <StatusLabel status={{ label: amount.text, tone: amount.tone }} />
    </View>
  );
}

export function SummarySection({
  summary,
  ...controls
}: Controls & { readonly summary: SharedContextPage.Summary }) {
  const coverage = rowControls(controls, "summary:coverage");
  const capture = rowControls(controls, "summary:capture");
  const usage = rowControls(controls, "summary:usage");
  return (
    <SettingsSection title={summary.title} footer={summary.meaning}>
      <DetailRow title={summary.coverage.label} description={summary.coverage.detail}>
        {summary.coverage.next === null ? null : (
          <IntentPill intent={summary.coverage.next} primary {...coverage} />
        )}
      </DetailRow>
      <DetailRow
        separated
        title={summary.capture.title}
        description={summary.capture.meaning}
        status={summary.capture.status}
        accessory={<ToggleSwitch toggle={summary.capture} {...capture} />}
      />
      <DetailRow
        separated
        title={summary.usage.title}
        description={summary.usage.detail}
        status={summary.usage.status}
      >
        <UsageMeter amount={summary.usage.amount} label={summary.usage.name} />
        <IntentPill intent={summary.changeLimit} {...usage} />
      </DetailRow>
    </SettingsSection>
  );
}

export function AttentionSection({
  attention,
  onFilter,
  ...controls
}: Controls & {
  readonly attention: SharedContextPage.Attention;
  readonly onFilter: (filter: SharedContextPage.RecordFilter) => void;
}) {
  const review = attention.review;
  return (
    <SettingsSection title={attention.title}>
      {attention.requests.map((request, index) => {
        const row = rowControls(controls, `attention:${request.key}`);
        return (
          <DetailRow
            key={request.key}
            separated={index > 0}
            title={request.title}
            description={request.description}
            notes={[request.proposer, request.review?.blocked ?? null]}
          >
            {request.review === null ? null : (
              <IntentPill
                intent={request.review.intent}
                name={request.review.name}
                primary
                disabled={row.disabled || request.review.blocked !== null}
                onIntent={row.onIntent}
              />
            )}
            {request.approve === null ? null : (
              <IntentPill
                intent={request.approve.intent}
                name={request.approve.name}
                primary
                {...row}
              />
            )}
            <IntentPill intent={request.reject.intent} name={request.reject.name} {...row} />
          </DetailRow>
        );
      })}
      {review === null ? null : (
        <DetailRow separated={attention.requests.length > 0} title={review.label}>
          <ControlPill
            variant="pill"
            label={review.action}
            accessibilityLabel={`${review.action}: ${review.label}`}
            onPress={() => onFilter(review.filter)}
          />
        </DetailRow>
      )}
      {attention.empty === null ? null : <EmptyRow text={attention.empty} />}
    </SettingsSection>
  );
}

export function RecordsSection({
  records,
  requested,
  loading,
  failure,
  pageLoading,
  onFilter,
  onPage,
  onRetry,
  ...controls
}: Controls & {
  readonly records: SharedContextPage.Records;
  readonly requested: SharedContextPage.RecordFilter;
  readonly loading: string;
  readonly failure: SharedContextPage.LoadFailure | null;
  readonly pageLoading: boolean;
  readonly onFilter: (filter: SharedContextPage.RecordFilter) => void;
  readonly onPage: (after: RecordId | null) => void;
  readonly onRetry: () => void;
}) {
  const filterState = filterStatus(records.filter, requested, failure);
  const add = rowControls(controls, "records:add");
  return (
    <SettingsSection title={records.title}>
      <View className="gap-2 px-4 py-3">
        <SegmentedControl
          variant="card"
          options={records.filters.map((filter) => ({
            value: filter.value,
            label: filter.count === null ? filter.label : `${filter.label} (${filter.count})`,
          }))}
          selected={records.filter}
          onSelect={(next) => {
            if (next !== requested) onFilter(next);
          }}
        />
        {filterState.kind === "loading" ? <LiveNote text={loading} /> : null}
      </View>
      {records.list.kind === "loaded" ? null : (
        <ListLoadRow list={records.list} onRetry={onRetry} />
      )}
      {filterState.kind === "failed" ? (
        <DetailRow live separated title={SharedContextPage.LABELS.filterFailed}>
          <Button label={filterState.failure.retry} onPress={onRetry} />
        </DetailRow>
      ) : null}
      {records.rows.map((row) => {
        const rowState = rowControls(controls, `records:${row.key}`);
        return (
          <DetailRow
            key={row.key}
            separated
            title={row.text}
            status={{ label: row.kindLabel, tone: row.tone }}
            notes={[
              row.scopeLabel,
              row.currentMemory?.kind === "loaded"
                ? `${SharedContextPage.LABELS.currentMemory}: ${row.currentMemory.text}`
                : (row.currentMemory?.text ?? null),
              row.provenance,
            ]}
            accessory={
              row.more.length === 0 ? null : (
                <MoreMenu name={row.moreName} actions={row.more} {...rowState} />
              )
            }
          >
            {row.decisions.length === 0
              ? null
              : row.decisions.map((action, index) => (
                  <IntentPill
                    key={action.name}
                    intent={action.intent}
                    name={action.name}
                    primary={index === 0}
                    {...rowState}
                  />
                ))}
          </DetailRow>
        );
      })}
      {records.empty === null ? null : <EmptyRow text={records.empty} separated />}
      {records.paging === null ? null : (
        <PagingRow
          paging={records.paging}
          disabled={pageLoading || filterState.kind !== "settled"}
          onFirst={() => onPage(null)}
          onNext={() => {
            if (records.paging?.next) onPage(records.paging.next.after);
          }}
        />
      )}
      <ActionRow
        label={records.addMemory.label}
        disabled={add.disabled}
        onPress={() => add.onIntent(records.addMemory)}
      />
    </SettingsSection>
  );
}

export function ProjectsSection({
  projects,
  ...controls
}: Controls & { readonly projects: SharedContextPage.Projects }) {
  const create = rowControls(controls, "projects:create");
  const link = rowControls(controls, "projects:link");
  return (
    <SettingsSection title={projects.title} footer={projects.meaning}>
      {projects.rows.map((project, index) => {
        const row = rowControls(controls, `projects:${project.key}`);
        return (
          <View
            key={project.key}
            className={index > 0 ? "border-t border-border-subtle" : undefined}
          >
            <DetailRow
              title={project.name}
              description={project.summary}
              accessory={
                <MoreMenu name={project.moreName} actions={[project.deleteHistory]} {...row} />
              }
            >
              <IntentPill
                intent={project.addMemory.intent}
                name={project.addMemory.name}
                {...row}
              />
            </DetailRow>
            {project.links.map((item) => (
              <LinkRow key={item.key} link={item} {...controls} />
            ))}
          </View>
        );
      })}
      {projects.empty === null ? null : <EmptyRow text={projects.empty} />}
      <ActionRow
        label={projects.create.label}
        disabled={create.disabled}
        onPress={() => create.onIntent(projects.create)}
      />
      {projects.link === null ? null : (
        <ActionRow
          label={projects.link.label}
          disabled={link.disabled}
          onPress={() => {
            if (projects.link !== null) link.onIntent(projects.link);
          }}
        />
      )}
      {projects.linkHint === null || projects.empty !== null ? null : (
        <EmptyRow text={projects.linkHint} separated />
      )}
    </SettingsSection>
  );
}

function LinkRow({ link, ...controls }: Controls & { readonly link: SharedContextPage.LinkRow }) {
  if (link.state !== "active")
    return (
      <DetailRow
        separated
        nested
        title={link.checkout}
        status={link.status}
        notes={[link.environment, link.path, link.detail]}
      />
    );
  const row = rowControls(controls, `links:${link.key}`);
  return (
    <DetailRow
      separated
      nested
      title={link.checkout}
      status={link.status}
      notes={[link.environment, link.path, link.workScope.label, link.detail]}
      accessory={<ToggleSwitch toggle={link.capture} {...row} />}
    >
      <IntentPill
        intent={link.workScope.choose.intent}
        name={link.workScope.choose.name}
        {...row}
      />
      {link.workScope.clear === null ? null : (
        <IntentPill
          intent={link.workScope.clear.intent}
          name={link.workScope.clear.name}
          {...row}
        />
      )}
      <IntentPill intent={link.unlink.intent} name={link.unlink.name} {...row} />
    </DetailRow>
  );
}

export function DestinationsSection({
  destinations,
  chooser,
  ...controls
}: Controls & {
  readonly destinations: SharedContextPage.Destinations;
  readonly chooser: ReactNode;
}) {
  const [choosing, setChoosing] = useState(false);
  return (
    <SettingsSection title={destinations.title} footer={destinations.meaning}>
      {destinations.rows.map((row, index) => (
        <DetailRow
          key={row.key}
          separated={index > 0}
          title={row.label}
          status={row.status}
          notes={[row.kindLabel, row.environment]}
          accessory={
            <ToggleSwitch
              toggle={row.sharing}
              {...rowControls(controls, `destinations:${row.key}`)}
            />
          }
        />
      ))}
      {destinations.empty === null ? null : <EmptyRow text={destinations.empty} />}
      <View className="border-t border-border-subtle">
        <RowPressable
          accessibilityRole="button"
          accessibilityLabel={destinations.add}
          accessibilityState={{ expanded: choosing }}
          onPress={() => setChoosing(!choosing)}
          className="bg-grouped-card"
        >
          <ListRowLayout
            icon="plus"
            label={destinations.add}
            accessory={<Chevron open={choosing} />}
          />
        </RowPressable>
      </View>
      {choosing ? chooser : null}
    </SettingsSection>
  );
}

function Chevron({ open }: { readonly open: boolean }) {
  return (
    <SymbolView
      name={open ? "chevron.up" : "chevron.down"}
      size={14}
      tintColorClassName="accent-chevron"
      type="monochrome"
      weight="semibold"
    />
  );
}

export function ImportsSection({
  imports,
  pageLoading,
  onPage,
  onRetry,
  ...controls
}: Controls & {
  readonly imports: SharedContextPage.Imports;
  readonly pageLoading: boolean;
  readonly onPage: (after: ImportGrantId | null) => void;
  readonly onRetry: () => void;
}) {
  const add = rowControls(controls, "imports:add");
  return (
    <SettingsSection title={imports.title} footer={imports.meaning}>
      {imports.folders.map((folder, index) => {
        const row = rowControls(controls, `imports:folder:${folder.key}`);
        return (
          <DetailRow
            key={folder.key}
            separated={index > 0}
            title={folder.label}
            status={folder.status}
            notes={[folder.environment, folder.path, folder.source, folder.review?.blocked ?? null]}
          >
            {folder.review === null ? null : (
              <IntentPill
                intent={folder.review.intent}
                name={folder.review.name}
                primary
                disabled={row.disabled || folder.review.blocked !== null}
                onIntent={row.onIntent}
              />
            )}
            {folder.approveAgain === null ? null : (
              <IntentPill
                intent={folder.approveAgain.intent}
                name={folder.approveAgain.name}
                {...row}
              />
            )}
            {folder.revoke === null ? null : (
              <IntentPill intent={folder.revoke.intent} name={folder.revoke.name} {...row} />
            )}
          </DetailRow>
        );
      })}
      {imports.empty === null ? null : <EmptyRow text={imports.empty} />}
      {imports.list.kind === "loaded" ? null : (
        <ListLoadRow list={imports.list} onRetry={onRetry} />
      )}
      {imports.grants.map((grant) => {
        const row = rowControls(controls, `imports:grant:${grant.key}`);
        return (
          <DetailRow
            key={grant.key}
            separated
            title={grant.project}
            description={grant.detail}
            status={grant.status}
            notes={[grant.retry?.blocked ?? null]}
          >
            {grant.retry === null ? null : (
              <IntentPill
                intent={grant.retry.intent}
                name={grant.retry.name}
                disabled={row.disabled || grant.retry.blocked !== null}
                onIntent={row.onIntent}
              />
            )}
          </DetailRow>
        );
      })}
      {imports.paging === null ? null : (
        <PagingRow
          paging={imports.paging}
          disabled={pageLoading}
          onFirst={() => onPage(null)}
          onNext={() => {
            if (imports.paging?.next) onPage(imports.paging.next.after);
          }}
        />
      )}
      {imports.addFolderHint === null ? null : <EmptyRow text={imports.addFolderHint} separated />}
      {imports.addFolder.map((action) => (
        <ActionRow
          key={action.label}
          label={action.label}
          disabled={add.disabled}
          onPress={() => add.onIntent(action)}
        />
      ))}
      <DetailRow separated title={imports.detectionLimit} />
    </SettingsSection>
  );
}

export function DayDreamSection({
  dayDream,
  running,
  skipped,
  onCheckModels,
  ...controls
}: Controls & {
  readonly dayDream: SharedContextPage.DayDream;
  readonly running: boolean;
  readonly skipped: ReadonlyArray<string>;
  readonly onCheckModels: () => void;
}) {
  const toggle = dayDream.status.enabled ? dayDream.disable : dayDream.enable;
  const models = dayDream.models;
  const status = rowControls(controls, "day-dream:status");
  const schedule = rowControls(controls, "day-dream:schedule");
  return (
    <SettingsSection title={dayDream.title} footer={dayDream.meaning}>
      <DetailRow
        title={dayDream.status.label}
        description={dayDream.status.blocker}
        accessory={
          <ThemedSwitch
            accessibilityLabel={dayDream.title}
            accessibilityHint={dayDream.status.blocker ?? undefined}
            disabled={status.disabled || toggle === null}
            value={dayDream.status.enabled}
            onValueChange={() => {
              if (toggle !== null) status.onIntent(toggle);
            }}
          />
        }
      >
        {dayDream.running === null ? null : (
          <ControlPill variant="pill" label={dayDream.running} disabled />
        )}
        {dayDream.runNow === null ? null : <IntentPill intent={dayDream.runNow} {...status} />}
      </DetailRow>
      <DetailRow separated title={dayDream.schedule}>
        <IntentPill intent={dayDream.edit} {...schedule} />
      </DetailRow>
      <DetailRow
        separated
        title={
          running
            ? SharedContextPage.LABELS.checkingModels
            : models.kind === "unchecked"
              ? models.hint
              : SharedContextPage.LABELS.checkedModels
        }
        description={SharedContextPage.LABELS.dayDreamModel.mobile}
        notes={[
          dayDream.checkModels.blocked,
          ...(models.kind === "checked" ? models.rows.map((row) => row.text) : []),
          ...skipped,
        ]}
      >
        <ControlPill
          variant="primary"
          label={dayDream.checkModels.label}
          disabled={running || dayDream.checkModels.blocked !== null}
          onPress={onCheckModels}
        />
      </DetailRow>
      {dayDream.due === null ? null : <EmptyRow text={dayDream.due} separated />}
      {dayDream.runs.map((run) => (
        <DetailRow
          key={run.key}
          separated
          title={run.title}
          description={run.detail}
          status={run.status}
        >
          <IntentPill
            intent={run.outcomes.intent}
            name={run.outcomes.name}
            {...rowControls(controls, `day-dream:run:${run.key}`)}
          />
        </DetailRow>
      ))}
      {dayDream.olderRuns === null ? null : <EmptyRow text={dayDream.olderRuns} separated />}
    </SettingsSection>
  );
}

export function EnvironmentsSection({
  environments,
  checking,
  onCheck,
  clearHeld,
  ...controls
}: Controls & {
  readonly environments: SharedContextPage.Environments;
  readonly checking: ReadonlySet<EnvironmentId>;
  readonly onCheck: (target: SharedContextFlow.CheckTarget) => void;
  readonly clearHeld: (environmentId: EnvironmentId) => SharedContextFlow.Intent | null;
}) {
  return (
    <SettingsSection title={environments.title} footer={environments.meaning}>
      {environments.rows.map((row, index) => {
        const rowState = rowControls(controls, `environments:${row.key}`);
        return (
          <View key={row.key} className={index > 0 ? "border-t border-border-subtle" : undefined}>
            <DetailRow
              title={row.name}
              status={row.status}
              notes={[
                row.connection.label,
                row.detail,
                row.check.kind === "blocked" ? row.check.reason : null,
                row.local.kind === "failed" ? row.local.text : null,
                checking.has(row.key) ? SharedContextPage.LABELS.checking : null,
              ]}
            >
              <ControlPill
                variant="pill"
                label={row.check.label}
                accessibilityLabel={row.check.name}
                disabled={rowState.busy || checking.has(row.key) || row.check.kind === "blocked"}
                onPress={() => {
                  if (row.check.kind === "ready") onCheck(row.check.target);
                }}
              />
              {row.unlink.map((action) => (
                <IntentPill
                  key={action.name}
                  intent={action.intent}
                  name={action.name}
                  {...rowState}
                />
              ))}
            </DetailRow>
            {row.local.kind !== "checked" ? null : (
              <LocalCheckRow local={row.local} clear={clearHeld(row.key)} {...rowState} />
            )}
          </View>
        );
      })}
      {environments.empty === null ? null : <EmptyRow text={environments.empty} />}
    </SettingsSection>
  );
}

function LocalCheckRow(props: {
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
}

export function HistorySection({
  history,
  ...controls
}: Controls & { readonly history: SharedContextPage.History }) {
  const [open, setOpen] = useState(false);
  const deleteArchive = rowControls(controls, "history:delete-archive");
  return (
    <SettingsSection>
      <RowPressable
        accessibilityRole="button"
        accessibilityLabel={`${history.title}, ${history.summary}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        className="bg-grouped-card"
      >
        <ListRowLayout
          label={history.title}
          description={history.summary}
          accessory={<Chevron open={open} />}
        />
      </RowPressable>
      {open ? (
        <>
          {history.suppressions.map((row) => {
            const rowState = rowControls(controls, `history:${row.key}`);
            return (
              <DetailRow
                key={row.key}
                separated
                title={row.title}
                description={row.detail}
                status={row.status}
              >
                <IntentPill intent={row.view.intent} name={row.view.name} {...rowState} />
                {row.undo === null ? null : (
                  <IntentPill intent={row.undo.intent} name={row.undo.name} {...rowState} />
                )}
              </DetailRow>
            );
          })}
          {history.deletions.map((row) => (
            <DetailRow key={row.key} separated title={row.scope} status={row.status} />
          ))}
          {history.moreDeletions === null ? null : (
            <EmptyRow text={history.moreDeletions} separated />
          )}
          <DetailRow
            separated
            title={history.deleteArchive.label}
            description={history.deleteArchiveDetail}
          >
            <Button
              label={history.deleteArchive.label}
              tone="danger"
              disabled={deleteArchive.disabled}
              onPress={() => deleteArchive.onIntent(history.deleteArchive)}
            />
          </DetailRow>
        </>
      ) : null}
    </SettingsSection>
  );
}
