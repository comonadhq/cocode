import { useAtomValue } from "@effect/atom-react";
import {
  SharedContextLocal,
  managedRelaySessionAtom,
  type ManagedRelaySession,
  type SharedContextPanel,
} from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts";
import type { ProviderRootGrant, UnitRange } from "@cocode/contracts/sharedContext";
import type {
  SharedContextPreviewEntry,
  SharedContextStatusResult,
} from "@cocode/contracts/sharedContextRpc";
import * as Result from "effect/Result";
import { useRef, useState } from "react";
import { View } from "react-native";
import { sharedContextAccount, sharedContextLocal } from "../cloud/sharedContextState";
import { appAtomRegistry } from "../../state/atom-registry";
import { useAtomCommand } from "../../state/use-atom-command";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SelectionRow } from "../../components/ui/SelectionRow";
import { SettingsSection } from "./components/SettingsSection";

const projectKey = (project: SharedContextPanel.PanelContext["projects"][number]) =>
  JSON.stringify([project.environmentId, project.localProjectId]);

export function SharedContextEnvironmentStatus({
  session,
  context,
  onStatus,
}: {
  readonly session: ManagedRelaySession;
  readonly context: SharedContextPanel.PanelContext;
  readonly onStatus: (environmentId: EnvironmentId, status: SharedContextStatusResult) => void;
}) {
  const check = useAtomCommand(sharedContextLocal.status, { reportFailure: false });
  const remove = useAtomCommand(sharedContextLocal.removeHeld, { reportFailure: false });
  const [selected, setSelected] = useState(
    context.projects[0] === undefined ? "" : projectKey(context.projects[0]),
  );
  const [status, setStatus] = useState<SharedContextStatusResult | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const project = context.projects.find((item) => projectKey(item) === selected);
  const canCheck = useAtomValue(
    sharedContextLocal.status.permissionAtom(project?.environmentId ?? null),
  );
  const canRemove = useAtomValue(
    sharedContextLocal.removeHeld.permissionAtom(project?.environmentId ?? null),
  );
  const isCurrent = () => appAtomRegistry.get(managedRelaySessionAtom) === session;
  async function refresh() {
    if (project === undefined || !isCurrent()) return;
    setBusy(true);
    setMessage(null);
    const result = await check({
      environmentId: project.environmentId,
      input: { projectId: project.localProjectId },
    });
    if (!isCurrent()) return;
    setBusy(false);
    if (result._tag === "Failure") {
      setMessage(
        "This connection cannot check shared context. Connect with settings access or update the environment.",
      );
      return;
    }
    if (result.value.projectId !== project.localProjectId) {
      setMessage("The project changed. Choose it again.");
      return;
    }
    setStatus(result.value);
    onStatus(project.environmentId, result.value);
  }
  async function clear() {
    if (project === undefined || status?.availability.kind !== "held" || !isCurrent()) return;
    setBusy(true);
    const result = await remove({
      environmentId: project.environmentId,
      input: { accountId: status.availability.accountId },
    });
    if (!isCurrent()) return;
    setBusy(false);
    setConfirmClear(false);
    if (result._tag === "Failure")
      setMessage("The held local data could not be cleared. Try again.");
    else {
      setMessage("Held local data cleared. Cloud history stays unchanged.");
      await refresh();
    }
  }
  return (
    <SettingsSection
      title="Environment sharing status"
      footer="Account controls stay available offline. Connect an environment to review imports and local upload state."
    >
      <View className="gap-3 p-4">
        {context.projects.map((item) => (
          <SelectionRow
            key={projectKey(item)}
            title={item.name}
            subtitle={
              context.environments.find(
                (environment) => environment.environmentId === item.environmentId,
              )?.name ?? "Environment"
            }
            selected={projectKey(item) === selected}
            disabled={busy}
            onPress={() => {
              setSelected(projectKey(item));
              setStatus(null);
              setConfirmClear(false);
            }}
          />
        ))}
        <Button
          label="Check environment"
          disabled={busy || project === undefined || !canCheck}
          onPress={() => void refresh()}
        />
        {status !== null ? <AppText>{SharedContextLocal.statusText(status)}</AppText> : null}
        {message !== null ? <AppText accessibilityRole="alert">{message}</AppText> : null}
        {status?.availability.kind === "held" ? (
          <View className="gap-3">
            {confirmClear ? (
              <>
                <AppText>
                  Clear held local shared data? Pending uploads will be discarded. Cloud history
                  stays.
                </AppText>
                <Button
                  label="Clear held local data"
                  tone="danger"
                  disabled={busy || !canRemove}
                  onPress={() => void clear()}
                />
                <Button
                  label="Cancel"
                  tone="text"
                  disabled={busy}
                  onPress={() => setConfirmClear(false)}
                />
              </>
            ) : (
              <Button
                label="Clear held local data"
                disabled={busy || !canRemove}
                onPress={() => setConfirmClear(true)}
              />
            )}
          </View>
        ) : null}
      </View>
    </SettingsSection>
  );
}

export function SharedContextImportReview({
  session,
  root,
  context,
  links,
  onMessage,
}: {
  readonly session: ManagedRelaySession;
  readonly root: ProviderRootGrant;
  readonly context: SharedContextPanel.PanelContext;
  readonly links: Parameters<typeof SharedContextLocal.importTargets>[1];
  readonly onMessage: (message: string) => void;
}) {
  const scan = useAtomCommand(sharedContextLocal.preview, { reportFailure: false });
  const read = useAtomCommand(sharedContextLocal.text, { reportFailure: false });
  const enqueue = useAtomCommand(sharedContextLocal.enqueue, { reportFailure: false });
  const control = useAtomCommand(sharedContextAccount.control, { reportFailure: false });
  const query = useAtomCommand(sharedContextAccount.query, { reportFailure: false });
  const targets = SharedContextLocal.importTargets(context, links, root.environmentId);
  const [targetId, setTargetId] = useState(targets[0]?.localProjectId ?? "");
  const target = targets.find((item) => item.localProjectId === targetId);
  const [preview, setPreview] = useState<SharedContextLocal.ImportPreview | null>(null);
  const [selected, setSelected] = useState<Readonly<Record<string, ReadonlyArray<UnitRange>>>>({});
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(0);
  const [outcomePage, setOutcomePage] = useState(0);
  const [rangePages, setRangePages] = useState<Readonly<Record<string, number>>>({});
  const [content, setContent] = useState<{
    readonly entry: SharedContextPreviewEntry;
    readonly text: string;
    readonly offset: number;
    readonly next: number | null;
    readonly previous: ReadonlyArray<number>;
  } | null>(null);
  const requestVersion = useRef(0);
  const canScan = useAtomValue(sharedContextLocal.preview.permissionAtom(root.environmentId));
  const canRead = useAtomValue(sharedContextLocal.text.permissionAtom(root.environmentId));
  const canQueue = useAtomValue(sharedContextLocal.enqueue.permissionAtom(root.environmentId));
  const isCurrent = () => appAtomRegistry.get(managedRelaySessionAtom) === session;
  async function discover(continuation?: string) {
    if (target === undefined || !isCurrent()) return;
    const version = ++requestVersion.current;
    setBusy(true);
    onMessage("");
    const result = await scan({
      environmentId: root.environmentId,
      input: {
        projectId: target.localProjectId,
        rootId: root.rootId,
        ...(continuation === undefined ? {} : { continuation }),
      },
    });
    if (!isCurrent() || version !== requestVersion.current) return;
    setBusy(false);
    if (result._tag === "Failure") {
      onMessage(
        "This folder could not be reviewed. Check the environment and its settings access.",
      );
      return;
    }
    if (result.value.kind === "unavailable") {
      onMessage("Review is unavailable. Check the account, project link and folder approval.");
      return;
    }
    setPreview(result.value);
    setSelected({});
    setPage(0);
    setOutcomePage(0);
    setRangePages({});
    setContent(null);
  }
  async function readPage(
    entry: SharedContextPreviewEntry,
    offset: number,
    previous: ReadonlyArray<number>,
  ) {
    setBusy(true);
    const result = await read({
      environmentId: root.environmentId,
      input: {
        previewId: entry.previewId,
        artifactKey: entry.artifact.artifactKey,
        offset,
        maxBytes: 8_192,
      },
    });
    if (!isCurrent()) return;
    setBusy(false);
    if (result._tag === "Failure") {
      onMessage("Reviewed content could not be loaded. Try again.");
      return;
    }
    const checked = SharedContextLocal.checkedText(entry, result.value, offset);
    if (Result.isFailure(checked)) {
      onMessage(checked.failure.message);
      return;
    }
    setContent({
      entry,
      offset,
      text: checked.success.maskedText,
      next: checked.success.nextOffset,
      previous,
    });
  }
  function toggle(entry: SharedContextPreviewEntry) {
    setSelected((current) => {
      const next = { ...current };
      if (next[entry.artifact.artifactKey] === undefined)
        next[entry.artifact.artifactKey] = entry.ranges;
      else delete next[entry.artifact.artifactKey];
      return next;
    });
  }
  function range(key: string, index: number, edge: "first" | "last", value: string) {
    setSelected((current) => ({
      ...current,
      [key]: (current[key] ?? []).map((item, itemIndex) =>
        itemIndex === index
          ? { ...item, [edge]: value.trim() === "" ? Number.NaN : Number(value) }
          : item,
      ),
    }));
  }
  async function approve() {
    if (preview === null || target === undefined) return;
    setBusy(true);
    const result = await SharedContextLocal.approveImport(
      {
        accountId: session.accountId,
        environmentId: root.environmentId,
        sharedProjectId: target.sharedProjectId,
        rootId: root.rootId,
        preview,
        selected: Object.entries(selected).map(([artifactKey, ranges]) => ({
          artifactKey,
          ranges,
        })),
      },
      {
        isCurrent,
        control: (command) => control({ session, command }),
        query: (request) => query({ session, query: request }),
        enqueue: (input) => enqueue({ environmentId: root.environmentId, input }),
      },
    );
    if (!isCurrent()) return;
    setBusy(false);
    onMessage(result.message);
    if (result.queued) setSelected({});
  }
  return (
    <SettingsSection
      title={`Review import · ${root.originLabel}`}
      footer="Files stay local until you approve this exact selection. Check reviewed text for secrets. Imported memories and plans stay suggestions."
    >
      <View className="gap-4 p-4">
        {targets.map((item) => (
          <SelectionRow
            key={item.localProjectId}
            title={item.name}
            selected={item.localProjectId === targetId}
            disabled={busy}
            onPress={() => {
              requestVersion.current += 1;
              setTargetId(item.localProjectId);
              setPreview(null);
              setSelected({});
              setContent(null);
            }}
          />
        ))}
        {targets.length === 0 ? (
          <AppText>Link a project in this environment before importing.</AppText>
        ) : null}
        <Button
          label="Build preview"
          disabled={busy || target === undefined || !canScan}
          onPress={() => void discover()}
        />
        {preview !== null ? (
          <>
            <AppText>
              {preview.volume.contentFilesRead} files read for review ·{" "}
              {(preview.volume.reviewedBytes / 1_048_576).toFixed(1)} MiB ·{" "}
              {preview.coverage === "partial" ? "Partial coverage" : "Scan complete"}
            </AppText>
            {preview.omittedEntries > 0 || preview.omittedOutcomes > 0 ? (
              <AppText>
                {preview.omittedEntries} preview entries and {preview.omittedOutcomes} outcomes
                could not fit. Use a smaller folder for a fuller review.
              </AppText>
            ) : null}
            {preview.outcomes
              .filter((outcome) => outcome.kind !== "artifact")
              .slice(outcomePage * 20, (outcomePage + 1) * 20)
              .map((outcome) => (
                <AppText key={`${outcome.kind}-${outcome.relativePath}`} textRole="footnote">
                  {outcome.relativePath}:{" "}
                  {outcome.kind === "limit"
                    ? "Scan limit reached"
                    : outcome.kind === "unreadable"
                      ? "Could not read"
                      : outcome.kind === "unsupported"
                        ? "Unsupported format"
                        : "Excluded"}
                </AppText>
              ))}
            {preview.outcomes.filter((outcome) => outcome.kind !== "artifact").length > 20 ? (
              <View className="flex-row gap-2">
                <Button
                  label="Previous outcomes"
                  disabled={busy || outcomePage === 0}
                  onPress={() => setOutcomePage(outcomePage - 1)}
                />
                <Button
                  label="Next outcomes"
                  disabled={
                    busy ||
                    (outcomePage + 1) * 20 >=
                      preview.outcomes.filter((outcome) => outcome.kind !== "artifact").length
                  }
                  onPress={() => setOutcomePage(outcomePage + 1)}
                />
              </View>
            ) : null}
            {preview.entries.slice(page * 10, (page + 1) * 10).map((entry) => (
              <View key={entry.artifact.artifactKey} className="gap-3 border-t border-border pt-3">
                <SelectionRow
                  title={entry.artifact.relativePath}
                  subtitle={`${entry.sourceKind.replaceAll("-", " ")} source · ${entry.masking.length} masked ranges`}
                  role="checkbox"
                  selected={selected[entry.artifact.artifactKey] !== undefined}
                  disabled={busy || entry.sourceKind === "unsupported" || entry.ranges.length === 0}
                  onPress={() => toggle(entry)}
                />
                <Button
                  label="Read reviewed text"
                  disabled={busy || !canRead}
                  onPress={() =>
                    setContent({
                      entry,
                      text: entry.reviewedMaskedText,
                      offset: 0,
                      next: entry.nextTextOffset,
                      previous: [],
                    })
                  }
                />
                {(selected[entry.artifact.artifactKey] ?? [])
                  .slice(
                    (rangePages[entry.artifact.artifactKey] ?? 0) * 8,
                    ((rangePages[entry.artifact.artifactKey] ?? 0) + 1) * 8,
                  )
                  .map((item, index) => (
                    <View
                      key={`${entry.artifact.artifactKey}-${entry.ranges[(rangePages[entry.artifact.artifactKey] ?? 0) * 8 + index]?.first}`}
                      className="gap-2"
                    >
                      <AppText textRole="footnote">First source item</AppText>
                      <AppTextInput
                        accessibilityLabel="First source item"
                        keyboardType="number-pad"
                        value={Number.isFinite(item.first) ? String(item.first) : ""}
                        editable={!busy}
                        onChangeText={(value) =>
                          range(
                            entry.artifact.artifactKey,
                            (rangePages[entry.artifact.artifactKey] ?? 0) * 8 + index,
                            "first",
                            value,
                          )
                        }
                      />
                      <AppText textRole="footnote">Last source item</AppText>
                      <AppTextInput
                        accessibilityLabel="Last source item"
                        keyboardType="number-pad"
                        value={Number.isFinite(item.last) ? String(item.last) : ""}
                        editable={!busy}
                        onChangeText={(value) =>
                          range(
                            entry.artifact.artifactKey,
                            (rangePages[entry.artifact.artifactKey] ?? 0) * 8 + index,
                            "last",
                            value,
                          )
                        }
                      />
                    </View>
                  ))}
                {(selected[entry.artifact.artifactKey]?.length ?? 0) > 8 ? (
                  <View className="flex-row flex-wrap gap-2">
                    <Button
                      label="Previous ranges"
                      disabled={busy || (rangePages[entry.artifact.artifactKey] ?? 0) === 0}
                      onPress={() =>
                        setRangePages((current) => ({
                          ...current,
                          [entry.artifact.artifactKey]:
                            (current[entry.artifact.artifactKey] ?? 0) - 1,
                        }))
                      }
                    />
                    <Button
                      label="Next ranges"
                      disabled={
                        busy ||
                        ((rangePages[entry.artifact.artifactKey] ?? 0) + 1) * 8 >=
                          (selected[entry.artifact.artifactKey]?.length ?? 0)
                      }
                      onPress={() =>
                        setRangePages((current) => ({
                          ...current,
                          [entry.artifact.artifactKey]:
                            (current[entry.artifact.artifactKey] ?? 0) + 1,
                        }))
                      }
                    />
                  </View>
                ) : null}
              </View>
            ))}
            <View className="flex-row flex-wrap gap-2">
              <Button
                label="Previous files"
                disabled={busy || page === 0}
                onPress={() => setPage(page - 1)}
              />
              <Button
                label="Next files"
                disabled={busy || (page + 1) * 10 >= preview.entries.length}
                onPress={() => setPage(page + 1)}
              />
              {preview.continuation !== null ? (
                <Button
                  label="Scan next batch"
                  disabled={busy}
                  onPress={() => void discover(preview.continuation ?? undefined)}
                />
              ) : null}
            </View>
            {content !== null ? (
              <View className="gap-3">
                <AppText className="font-cocode-medium">
                  Reviewed text · {content.entry.artifact.relativePath}
                </AppText>
                <AppText selectable>{content.text}</AppText>
                <View className="flex-row flex-wrap gap-2">
                  <Button
                    label="Previous text"
                    disabled={busy || content.previous.length === 0}
                    onPress={() => {
                      const previous = content.previous.at(-1);
                      if (previous !== undefined)
                        void readPage(content.entry, previous, content.previous.slice(0, -1));
                    }}
                  />
                  <Button
                    label="Next text"
                    disabled={busy || content.next === null}
                    onPress={() => {
                      if (content.next !== null)
                        void readPage(content.entry, content.next, [
                          ...content.previous,
                          content.offset,
                        ]);
                    }}
                  />
                </View>
              </View>
            ) : null}
            <Button
              label="Approve selected import"
              tone="primary"
              disabled={busy || !canQueue || Object.keys(selected).length === 0}
              onPress={() => void approve()}
            />
          </>
        ) : null}
      </View>
    </SettingsSection>
  );
}
