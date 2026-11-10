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
  MoreMenu,
  PagingRow,
  ToggleSwitch,
  type RunIntent,
} from "./SharedContextRows";

interface Controls {
  readonly pending: boolean;
  readonly onIntent: RunIntent;
}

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

export function SummarySection({
  summary,
  pending,
  onIntent,
}: Controls & { readonly summary: SharedContextPage.Summary }) {
  return (
    <SettingsSection title={summary.title} footer={summary.meaning}>
      <DetailRow title={summary.coverage.label} description={summary.coverage.detail}>
        {summary.coverage.next === null ? null : (
          <IntentPill
            intent={summary.coverage.next}
            primary
            disabled={pending}
            onIntent={onIntent}
          />
        )}
      </DetailRow>
      <DetailRow
        separated
        title={summary.capture.title}
        description={summary.capture.meaning}
        status={summary.capture.status}
        accessory={<ToggleSwitch toggle={summary.capture} disabled={pending} onIntent={onIntent} />}
      />
      <DetailRow
        separated
        title={summary.usage.title}
        description={summary.usage.detail}
        status={summary.usage.status}
      >
        {summary.usage.fraction === null ? null : (
          <Progress className="w-full" value={summary.usage.fraction} label={summary.usage.name} />
        )}
        <IntentPill intent={summary.changeLimit} disabled={pending} onIntent={onIntent} />
      </DetailRow>
    </SettingsSection>
  );
}

export function AttentionSection({
  attention,
  pending,
  onIntent,
  onFilter,
}: Controls & {
  readonly attention: SharedContextPage.Attention;
  readonly onFilter: (filter: SharedContextPage.RecordFilter) => void;
}) {
  const review = attention.review;
  return (
    <SettingsSection title={attention.title}>
      {attention.requests.map((request, index) => (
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
              disabled={pending || request.review.blocked !== null}
              onIntent={onIntent}
            />
          )}
          {request.approve === null ? null : (
            <IntentPill
              intent={request.approve.intent}
              name={request.approve.name}
              primary
              disabled={pending}
              onIntent={onIntent}
            />
          )}
          <IntentPill
            intent={request.reject.intent}
            name={request.reject.name}
            disabled={pending}
            onIntent={onIntent}
          />
        </DetailRow>
      ))}
      {review === null ? null : (
        <DetailRow separated={attention.requests.length > 0} title={review.label}>
          <ControlPill
            variant="pill"
            label={review.action}
            accessibilityLabel={`${review.action}: ${review.label}`}
            disabled={pending}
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
  selected,
  loading,
  failure,
  pending,
  onIntent,
  onFilter,
  onPage,
  onRetry,
}: Controls & {
  readonly records: SharedContextPage.Records;
  readonly selected: SharedContextPage.RecordFilter;
  readonly loading: string;
  readonly failure: SharedContextPage.LoadFailure | null;
  readonly onFilter: (filter: SharedContextPage.RecordFilter) => void;
  readonly onPage: (after: RecordId | null) => void;
  readonly onRetry: () => void;
}) {
  const settled = selected === records.filter;
  return (
    <SettingsSection title={records.title}>
      <View className="px-4 py-3">
        <SegmentedControl
          variant="card"
          options={records.filters.map((filter) => ({
            value: filter.value,
            label: filter.count === null ? filter.label : `${filter.label} (${filter.count})`,
          }))}
          selected={selected}
          onSelect={onFilter}
        />
      </View>
      {settled ? (
        <>
          {records.rows.map((row) => (
            <DetailRow
              key={row.key}
              separated
              title={row.text}
              status={{ label: row.kindLabel, tone: row.tone }}
              notes={[
                row.scopeLabel,
                row.currentMemory === null
                  ? null
                  : `${SharedContextPage.LABELS.currentMemory}: ${row.currentMemory}`,
                row.provenance,
              ]}
              accessory={
                row.more.length === 0 ? null : (
                  <MoreMenu
                    name={row.moreName}
                    actions={row.more}
                    disabled={pending}
                    onIntent={onIntent}
                  />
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
                      disabled={pending}
                      onIntent={onIntent}
                    />
                  ))}
            </DetailRow>
          ))}
          {records.empty === null ? null : <EmptyRow text={records.empty} separated />}
          {records.paging === null ? null : (
            <PagingRow
              paging={records.paging}
              disabled={pending}
              onFirst={() => onPage(null)}
              onNext={() => {
                if (records.paging?.next) onPage(records.paging.next.after);
              }}
            />
          )}
        </>
      ) : failure === null || failure.retrying ? (
        <DetailRow live separated title={loading} />
      ) : (
        <DetailRow live separated title={SharedContextPage.LABELS.filterFailed}>
          <Button label={failure.retry} onPress={onRetry} />
        </DetailRow>
      )}
      <ActionRow
        label={records.addMemory.label}
        disabled={pending}
        onPress={() => onIntent(records.addMemory)}
      />
    </SettingsSection>
  );
}

export function ProjectsSection({
  projects,
  pending,
  onIntent,
}: Controls & { readonly projects: SharedContextPage.Projects }) {
  return (
    <SettingsSection title={projects.title} footer={projects.meaning}>
      {projects.rows.map((project, index) => (
        <View key={project.key} className={index > 0 ? "border-t border-border-subtle" : undefined}>
          <DetailRow
            title={project.name}
            description={project.summary}
            accessory={
              <MoreMenu
                name={project.moreName}
                actions={[project.deleteHistory]}
                disabled={pending}
                onIntent={onIntent}
              />
            }
          >
            <IntentPill
              intent={project.addMemory.intent}
              name={project.addMemory.name}
              disabled={pending}
              onIntent={onIntent}
            />
          </DetailRow>
          {project.links.map((link) => (
            <LinkRow key={link.key} link={link} pending={pending} onIntent={onIntent} />
          ))}
        </View>
      ))}
      {projects.empty === null ? null : <EmptyRow text={projects.empty} />}
      <ActionRow
        label={projects.create.label}
        disabled={pending}
        onPress={() => onIntent(projects.create)}
      />
      {projects.link === null ? null : (
        <ActionRow
          label={projects.link.label}
          disabled={pending}
          onPress={() => {
            if (projects.link !== null) onIntent(projects.link);
          }}
        />
      )}
      {projects.linkHint === null || projects.empty !== null ? null : (
        <EmptyRow text={projects.linkHint} separated />
      )}
    </SettingsSection>
  );
}

function LinkRow({
  link,
  pending,
  onIntent,
}: Controls & { readonly link: SharedContextPage.LinkRow }) {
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
  return (
    <DetailRow
      separated
      nested
      title={link.checkout}
      status={link.status}
      notes={[link.environment, link.path, link.workScope.label, link.detail]}
      accessory={<ToggleSwitch toggle={link.capture} disabled={pending} onIntent={onIntent} />}
    >
      <IntentPill
        intent={link.workScope.choose.intent}
        name={link.workScope.choose.name}
        disabled={pending}
        onIntent={onIntent}
      />
      {link.workScope.clear === null ? null : (
        <IntentPill
          intent={link.workScope.clear.intent}
          name={link.workScope.clear.name}
          disabled={pending}
          onIntent={onIntent}
        />
      )}
      <IntentPill
        intent={link.unlink.intent}
        name={link.unlink.name}
        disabled={pending}
        onIntent={onIntent}
      />
    </DetailRow>
  );
}

export function DestinationsSection({
  destinations,
  pending,
  onIntent,
  chooser,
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
          accessory={<ToggleSwitch toggle={row.sharing} disabled={pending} onIntent={onIntent} />}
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
  pending,
  onIntent,
  onPage,
}: Controls & {
  readonly imports: SharedContextPage.Imports;
  readonly onPage: (after: ImportGrantId | null) => void;
}) {
  return (
    <SettingsSection title={imports.title} footer={imports.meaning}>
      {imports.folders.map((folder, index) => (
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
              disabled={pending || folder.review.blocked !== null}
              onIntent={onIntent}
            />
          )}
          {folder.approveAgain === null ? null : (
            <IntentPill
              intent={folder.approveAgain.intent}
              name={folder.approveAgain.name}
              disabled={pending}
              onIntent={onIntent}
            />
          )}
          {folder.revoke === null ? null : (
            <IntentPill
              intent={folder.revoke.intent}
              name={folder.revoke.name}
              disabled={pending}
              onIntent={onIntent}
            />
          )}
        </DetailRow>
      ))}
      {imports.empty === null ? null : <EmptyRow text={imports.empty} />}
      {imports.grants.map((grant) => (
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
              disabled={pending || grant.retry.blocked !== null}
              onIntent={onIntent}
            />
          )}
        </DetailRow>
      ))}
      {imports.paging === null ? null : (
        <PagingRow
          paging={imports.paging}
          disabled={pending}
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
          disabled={pending}
          onPress={() => onIntent(action)}
        />
      ))}
      <DetailRow separated title={imports.detectionLimit} />
    </SettingsSection>
  );
}

export function DayDreamSection({
  dayDream,
  pending,
  running,
  skipped,
  onIntent,
  onCheckModels,
}: Controls & {
  readonly dayDream: SharedContextPage.DayDream;
  readonly running: boolean;
  readonly skipped: ReadonlyArray<string>;
  readonly onCheckModels: () => void;
}) {
  const toggle = dayDream.status.enabled ? dayDream.disable : dayDream.enable;
  const models = dayDream.models;
  return (
    <SettingsSection title={dayDream.title} footer={dayDream.meaning}>
      <DetailRow
        title={dayDream.status.label}
        description={dayDream.status.blocker}
        accessory={
          <ThemedSwitch
            accessibilityLabel={dayDream.title}
            accessibilityHint={dayDream.status.blocker ?? undefined}
            disabled={pending || toggle === null}
            value={dayDream.status.enabled}
            onValueChange={() => {
              if (toggle !== null) onIntent(toggle);
            }}
          />
        }
      >
        {dayDream.runNow === null ? null : (
          <IntentPill intent={dayDream.runNow} disabled={pending} onIntent={onIntent} />
        )}
      </DetailRow>
      <DetailRow separated title={dayDream.schedule}>
        <IntentPill intent={dayDream.edit} disabled={pending} onIntent={onIntent} />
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
          disabled={pending || running || dayDream.checkModels.blocked !== null}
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
            disabled={pending}
            onIntent={onIntent}
          />
        </DetailRow>
      ))}
      {dayDream.olderRuns === null ? null : <EmptyRow text={dayDream.olderRuns} separated />}
    </SettingsSection>
  );
}

export function EnvironmentsSection({
  environments,
  pending,
  checking,
  checked,
  onIntent,
  onCheck,
  clearHeld,
}: Controls & {
  readonly environments: SharedContextPage.Environments;
  readonly checking: ReadonlySet<EnvironmentId>;
  readonly checked: ReadonlyMap<EnvironmentId, string>;
  readonly onCheck: (target: SharedContextFlow.CheckTarget) => void;
  readonly clearHeld: (environmentId: EnvironmentId) => (() => void) | null;
}) {
  return (
    <SettingsSection title={environments.title} footer={environments.meaning}>
      {environments.rows.map((row, index) => (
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
              disabled={pending || checking.has(row.key) || row.check.kind === "blocked"}
              onPress={() => {
                if (row.check.kind === "ready") onCheck(row.check.target);
              }}
            />
            {row.unlink.map((action) => (
              <IntentPill
                key={action.name}
                intent={action.intent}
                name={action.name}
                disabled={pending}
                onIntent={onIntent}
              />
            ))}
          </DetailRow>
          {row.local.kind !== "checked" ? null : (
            <LocalCheckRow
              local={row.local}
              checked={checked.get(row.key) ?? null}
              pending={pending}
              clear={clearHeld(row.key)}
            />
          )}
        </View>
      ))}
      {environments.empty === null ? null : <EmptyRow text={environments.empty} />}
    </SettingsSection>
  );
}

function LocalCheckRow(props: {
  readonly local: Extract<SharedContextPage.LocalCheck, { readonly kind: "checked" }>;
  readonly checked: string | null;
  readonly pending: boolean;
  readonly clear: (() => void) | null;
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
        props.checked,
      ]}
    >
      {clearHeld === null ? null : (
        <Button
          label={clearHeld.label}
          accessibilityLabel={clearHeld.name}
          tone="danger"
          disabled={props.pending || props.clear === null || clearHeld.blocked !== null}
          onPress={() => props.clear?.()}
        />
      )}
    </DetailRow>
  );
}

export function HistorySection({
  history,
  pending,
  onIntent,
}: Controls & { readonly history: SharedContextPage.History }) {
  const [open, setOpen] = useState(false);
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
          {history.suppressions.map((row) => (
            <DetailRow
              key={row.key}
              separated
              title={row.title}
              description={row.detail}
              status={row.status}
            >
              <IntentPill
                intent={row.view.intent}
                name={row.view.name}
                disabled={pending}
                onIntent={onIntent}
              />
              {row.undo === null ? null : (
                <IntentPill
                  intent={row.undo.intent}
                  name={row.undo.name}
                  disabled={pending}
                  onIntent={onIntent}
                />
              )}
            </DetailRow>
          ))}
          {history.deletions.map((row) => (
            <DetailRow key={row.key} separated title={row.scope} status={row.status} />
          ))}
          <DetailRow
            separated
            title={history.deleteArchive.label}
            description={history.deleteArchiveDetail}
          >
            <Button
              label={history.deleteArchive.label}
              tone="danger"
              disabled={pending}
              onPress={() => onIntent(history.deleteArchive)}
            />
          </DetailRow>
        </>
      ) : null}
    </SettingsSection>
  );
}
