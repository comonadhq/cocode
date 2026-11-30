import { useAtomValue } from "@effect/atom-react";
import {
  SharedContextLocal,
  SharedContextPage,
  managedRelaySessionAtom,
  type ManagedRelaySession,
  type SharedContextAccountCache,
  type SharedContextPanel,
} from "@cocode/client-runtime/relay";
import type { ProviderRootGrant, UnitRange } from "@cocode/contracts/sharedContext";
import type { SharedContextPreviewEntry } from "@cocode/contracts/sharedContextRpc";
import * as Result from "effect/Result";
import { useRef, useState } from "react";
import { View } from "react-native";
import { sharedContextAccount, sharedContextLocal } from "../cloud/sharedContextState";
import { appAtomRegistry } from "../../state/atom-registry";
import { useAtomCommand } from "../../state/use-atom-command";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { SelectionRow } from "../../components/ui/SelectionRow";
import { SettingsSection } from "./components/SettingsSection";

const TEXT = SharedContextPage.LABELS.importReview;

type Work = "build" | "scan" | "previous-text" | "next-text" | "approve";

const rangeName = (label: string, path: string, range: number, ranges: number) =>
  ranges > 1 ? `${label}, range ${range}: ${path}` : `${label}: ${path}`;

export function SharedContextImportReview({
  session,
  root,
  context,
  links,
  busy,
  onBusy,
  busyScope,
}: {
  readonly session: ManagedRelaySession;
  readonly root: ProviderRootGrant;
  readonly context: SharedContextPanel.PanelContext;
  readonly links: Parameters<typeof SharedContextLocal.importTargets>[1];
  readonly busy: boolean;
  readonly onBusy: (busy: boolean) => void;
  readonly busyScope?: SharedContextAccountCache.BusyScope;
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
  const [notice, setNotice] = useState<{
    readonly text: string;
    readonly tone: "default" | "danger";
  } | null>(null);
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
  const [working, setWorking] = useState<Work | null>(null);
  const requestVersion = useRef(0);
  const canScan = useAtomValue(sharedContextLocal.preview.permissionAtom(root.environmentId));
  const canRead = useAtomValue(sharedContextLocal.text.permissionAtom(root.environmentId));
  const canQueue = useAtomValue(sharedContextLocal.enqueue.permissionAtom(root.environmentId));
  const isCurrent = () => appAtomRegistry.get(managedRelaySessionAtom) === session;
  const begin = (work: Work) => {
    onBusy(true);
    setWorking(work);
  };
  const end = () => {
    onBusy(false);
    setWorking(null);
  };
  async function discover(continuation?: string) {
    if (target === undefined || !isCurrent()) return;
    const version = ++requestVersion.current;
    begin(continuation === undefined ? "build" : "scan");
    setNotice(null);
    const result = await scan({
      environmentId: root.environmentId,
      input: {
        projectId: target.localProjectId,
        rootId: root.rootId,
        ...(continuation === undefined ? {} : { continuation }),
      },
    });
    end();
    if (!isCurrent() || version !== requestVersion.current) return;
    if (result._tag === "Failure") {
      setNotice({ text: TEXT.scanFailed, tone: "danger" });
      return;
    }
    if (result.value.kind === "unavailable") {
      setNotice({ text: TEXT.unavailable(result.value.reason), tone: "danger" });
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
    work: Work,
  ) {
    begin(work);
    setNotice(null);
    const result = await read({
      environmentId: root.environmentId,
      input: {
        previewId: entry.previewId,
        artifactKey: entry.artifact.artifactKey,
        offset,
        maxBytes: 8_192,
      },
    });
    end();
    if (!isCurrent()) return;
    if (result._tag === "Failure") {
      setNotice({ text: TEXT.readFailed, tone: "danger" });
      return;
    }
    const checked = SharedContextLocal.checkedText(entry, result.value, offset);
    if (Result.isFailure(checked)) {
      setNotice({ text: checked.failure.message, tone: "danger" });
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
    const scope: SharedContextAccountCache.BusyScope = busyScope ?? { kind: "dialog" };
    const token = sharedContextAccount.beginBusy(appAtomRegistry, scope);
    if (token === null) return;
    begin("approve");
    try {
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
          control: (command) => control({ session, command, busyScope: scope }),
          query: (request) => query({ session, query: request }),
          enqueue: (input) => enqueue({ environmentId: root.environmentId, input }),
        },
      );
      if (!isCurrent()) return;
      setNotice({ text: result.message, tone: result.queued ? "default" : "danger" });
      if (result.queued) setSelected({});
    } finally {
      end();
      sharedContextAccount.endBusy(appAtomRegistry, token, { keepReloading: true });
    }
  }
  return (
    <SettingsSection title={TEXT.title(root.originLabel)} footer={TEXT.detail}>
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
        {targets.length === 0 ? <AppText>{TEXT.noProject}</AppText> : null}
        <Button
          label={TEXT.build}
          loading={working === "build"}
          disabled={busy || target === undefined || !canScan}
          onPress={() => void discover()}
        />
        {preview !== null ? (
          <>
            <AppText>{TEXT.volume(preview)}</AppText>
            {preview.omittedEntries > 0 || preview.omittedOutcomes > 0 ? (
              <AppText>{TEXT.omitted(preview)}</AppText>
            ) : null}
            {preview.outcomes
              .filter((outcome) => outcome.kind !== "artifact")
              .slice(outcomePage * 20, (outcomePage + 1) * 20)
              .map((outcome) => (
                <AppText key={`${outcome.kind}-${outcome.relativePath}`} textRole="footnote">
                  {TEXT.skipped(outcome.relativePath, outcome.kind)}
                </AppText>
              ))}
            {preview.outcomes.filter((outcome) => outcome.kind !== "artifact").length > 20 ? (
              <View className="flex-row gap-2">
                <Button
                  label={TEXT.previousOutcomes}
                  disabled={busy || outcomePage === 0}
                  onPress={() => setOutcomePage(outcomePage - 1)}
                />
                <Button
                  label={TEXT.nextOutcomes}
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
                  subtitle={TEXT.entry(entry)}
                  role="checkbox"
                  selected={selected[entry.artifact.artifactKey] !== undefined}
                  disabled={busy || entry.sourceKind === "unsupported" || entry.ranges.length === 0}
                  onPress={() => toggle(entry)}
                />
                <Button
                  label={TEXT.readText}
                  accessibilityLabel={`${TEXT.readText}: ${entry.artifact.relativePath}`}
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
                {content === null ||
                content.entry.artifact.artifactKey !== entry.artifact.artifactKey ? null : (
                  <View className="gap-3">
                    <AppText className="font-cocode-medium">
                      {TEXT.reviewedText(content.entry.artifact.relativePath)}
                    </AppText>
                    <AppText selectable>{content.text}</AppText>
                    <View className="flex-row flex-wrap gap-2">
                      <Button
                        label={TEXT.previousText}
                        loading={working === "previous-text"}
                        disabled={busy || content.previous.length === 0}
                        onPress={() => {
                          const previous = content.previous.at(-1);
                          if (previous !== undefined)
                            void readPage(
                              content.entry,
                              previous,
                              content.previous.slice(0, -1),
                              "previous-text",
                            );
                        }}
                      />
                      <Button
                        label={TEXT.nextText}
                        loading={working === "next-text"}
                        disabled={busy || content.next === null}
                        onPress={() => {
                          if (content.next !== null)
                            void readPage(
                              content.entry,
                              content.next,
                              [...content.previous, content.offset],
                              "next-text",
                            );
                        }}
                      />
                    </View>
                  </View>
                )}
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
                      <AppText textRole="footnote">{TEXT.firstItem}</AppText>
                      <AppTextInput
                        accessibilityLabel={rangeName(
                          TEXT.firstItem,
                          entry.artifact.relativePath,
                          (rangePages[entry.artifact.artifactKey] ?? 0) * 8 + index + 1,
                          selected[entry.artifact.artifactKey]?.length ?? 0,
                        )}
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
                      <AppText textRole="footnote">{TEXT.lastItem}</AppText>
                      <AppTextInput
                        accessibilityLabel={rangeName(
                          TEXT.lastItem,
                          entry.artifact.relativePath,
                          (rangePages[entry.artifact.artifactKey] ?? 0) * 8 + index + 1,
                          selected[entry.artifact.artifactKey]?.length ?? 0,
                        )}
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
                      label={TEXT.previousRanges}
                      accessibilityLabel={`${TEXT.previousRanges}: ${entry.artifact.relativePath}`}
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
                      label={TEXT.nextRanges}
                      accessibilityLabel={`${TEXT.nextRanges}: ${entry.artifact.relativePath}`}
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
                label={TEXT.previousFiles}
                disabled={busy || page === 0}
                onPress={() => setPage(page - 1)}
              />
              <Button
                label={TEXT.nextFiles}
                disabled={busy || (page + 1) * 10 >= preview.entries.length}
                onPress={() => setPage(page + 1)}
              />
              {preview.continuation !== null ? (
                <Button
                  label={TEXT.scanNext}
                  loading={working === "scan"}
                  disabled={busy}
                  onPress={() => void discover(preview.continuation ?? undefined)}
                />
              ) : null}
            </View>
            <Button
              label={TEXT.approve}
              tone="primary"
              loading={working === "approve"}
              disabled={busy || !canQueue || Object.keys(selected).length === 0}
              onPress={() => void approve()}
            />
          </>
        ) : null}
        {notice === null ? null : <Notice message={notice.text} tone={notice.tone} />}
      </View>
    </SettingsSection>
  );
}
