import {
  SharedContextFlow,
  SharedContextPage,
  SharedContextPanel,
  type ManagedRelaySession,
} from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { DateTimePicker } from "@expo/ui/community/datetime-picker";
import { useMessages } from "gt-react-native";
import { use, useEffect, useState, useSyncExternalStore } from "react";
import { Platform, ScrollView, View } from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { ControlPill } from "../../../components/ui/ControlPill";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { Notice } from "../../../components/ui/Notice";
import { ScreenScrollViewBottomInset } from "../../../components/ui/ScreenScrollView";
import { Sheet } from "../../../components/ui/Sheet";
import { Toast } from "../../../components/ui/Toast";
import { MOBILE_MOTION } from "../../../lib/designTokens";
import { filesystemEnvironment } from "../../../state/filesystem";
import { formatEnvironmentQueryError } from "../../../state/query";
import { useAtomQueryRunner } from "../../../state/use-atom-query-runner";
import { SettingsSection } from "../components/SettingsSection";
import { SharedContextImportReview } from "../SharedContextEnvironmentControls";
import { createFolderBrowseController } from "./folderBrowse";
import { DetailRow, IntentPill } from "./SharedContextRows";
import { extractPreviewOmittedNotice, type MobileFlowRunner } from "./screenState";

type Step = SharedContextFlow.Step;

interface FlowHost {
  readonly state: SharedContextFlow.FlowState;
  readonly runner: MobileFlowRunner;
  readonly data: SharedContextFlow.FlowData;
  readonly session: ManagedRelaySession;
  readonly context: SharedContextPanel.PanelContext;
  readonly environments: ReadonlyArray<SharedContextFlow.EnvironmentAccess>;
}

export function SharedContextFlowSheet(props: FlowHost) {
  return props.state.step === null ? null : <FlowSheet step={props.state.step} {...props} />;
}

export function SharedContextFlowNotice(props: {
  readonly state: SharedContextFlow.FlowState;
  readonly runner: MobileFlowRunner;
  readonly inset?: boolean;
}) {
  const notice = props.state.notice;
  return props.state.step !== null || notice === null ? null : (
    <View className={props.inset ? "px-4 pb-3" : undefined}>
      <Notice
        message={notice.text}
        tone={notice.tone === "error" ? "danger" : "default"}
        onDismiss={props.runner.closeSheet}
      />
    </View>
  );
}

const SUCCESS_TOAST_MS = 4_000;

export function SharedContextFlowToast(props: {
  readonly state: SharedContextFlow.FlowState;
  readonly runner: MobileFlowRunner;
  readonly busy: string | null;
}) {
  const insets = useSafeAreaInsets();
  const tabInset = use(ScreenScrollViewBottomInset);
  const notice = props.state.step === null ? props.state.notice : null;
  const busy = props.state.step === null && props.state.pending ? props.busy : null;
  const { closeSheet } = props.runner;
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- a timer hides a success toast after a few seconds
  useEffect(() => {
    if (notice?.tone !== "success") return;
    const timer = setTimeout(closeSheet, SUCCESS_TOAST_MS);
    return () => clearTimeout(timer);
  }, [notice, closeSheet]);
  const toast =
    notice !== null ? (
      <Toast
        message={notice.text}
        tone={notice.tone === "error" ? "danger" : "success"}
        onDismiss={closeSheet}
      />
    ) : busy !== null ? (
      <Toast message={busy} busy />
    ) : null;
  if (toast === null) return null;
  return (
    <Animated.View
      entering={FadeIn.duration(MOBILE_MOTION.enter).reduceMotion(ReduceMotion.System)}
      exiting={FadeOut.duration(MOBILE_MOTION.exit).reduceMotion(ReduceMotion.System)}
      className="absolute inset-x-4 z-[100]"
      style={{ bottom: Math.max(insets.bottom, 12) + tabInset + 8 }}
      pointerEvents="box-none"
      onAccessibilityEscape={closeSheet}
    >
      {toast}
    </Animated.View>
  );
}

function FlowSheet(props: FlowHost & { readonly step: Step }) {
  const insets = useSafeAreaInsets();
  const { step, state, runner } = props;
  const [importing, setImporting] = useState(false);
  const run = (intent: SharedContextFlow.Intent) => void runner.runSheetIntent(intent, props.data);
  return (
    <Sheet
      title={stepTitle(step)}
      onClose={runner.closeSheet}
      dismissDisabled={state.pending || importing}
    >
      <ScrollView
        className="flex-1 bg-sheet-solid"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 p-5"
        contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
      >
        <StepBody {...props} run={run} importing={importing} onImporting={setImporting} />
      </ScrollView>
    </Sheet>
  );
}

function stepTitle(step: Step): string {
  switch (step.kind) {
    case "form":
      return step.form.title;
    case "confirm":
    case "review":
      return step.title;
    case "scan":
      return step.root.originLabel;
    default: {
      const unhandled: never = step;
      return unhandled;
    }
  }
}

function StepBody(
  props: FlowHost & {
    readonly step: Step;
    readonly run: (intent: SharedContextFlow.Intent) => void;
    readonly importing: boolean;
    readonly onImporting: (importing: boolean) => void;
  },
) {
  const { step, state } = props;
  switch (step.kind) {
    case "form":
      return (
        <FlowForm
          key={step.form.key ?? step.form.title}
          form={step.form}
          pages={step.pages}
          notice={state.notice}
          environments={props.environments}
          pending={state.pending}
          onSubmit={(values) => void props.runner.submitSheet(values)}
          onMore={props.run}
        />
      );
    case "confirm":
      return (
        <View className="gap-5">
          <AppText selectable textRole="body" className="text-foreground">
            {step.text}
          </AppText>
          <FlowNotice notice={state.notice} />
          <Button
            label={step.confirm.label}
            tone={step.destructive ? "danger" : "primary"}
            loading={state.pending}
            fullWidth
            onPress={() => props.run(step.confirm)}
          />
        </View>
      );
    case "review": {
      const { body, omittedNotice } = extractPreviewOmittedNotice(step.text);
      return (
        <View className="gap-5">
          <PagedText key={body} text={body} />
          {omittedNotice === null ? null : (
            <Notice message={omittedNotice} tone="danger" icon="exclamationmark.triangle" />
          )}
          {step.lines.length === 0 ? null : (
            <SettingsSection>
              {step.lines.map((line, index) => (
                <DetailRow
                  key={line.key}
                  separated={index > 0}
                  title={line.title}
                  description={line.detail}
                  status={line.status}
                >
                  <IntentPill
                    intent={line.open.intent}
                    name={line.open.name}
                    disabled={state.pending}
                    onIntent={props.run}
                  />
                </DetailRow>
              ))}
            </SettingsSection>
          )}
          <FlowNotice notice={state.notice} />
          {step.confirm === null ? null : (
            <Button
              label={step.confirm.label}
              tone={step.destructive ? "danger" : "primary"}
              loading={state.pending}
              fullWidth
              onPress={() => {
                if (step.confirm !== null) props.run(step.confirm);
              }}
            />
          )}
        </View>
      );
    }
    case "scan":
      return props.data === null ? null : (
        <SharedContextImportReview
          session={props.session}
          root={step.root}
          context={props.context}
          links={props.data.overview.links}
          busy={props.importing}
          onBusy={props.onImporting}
          busyScope={props.runner.getActiveScope()}
        />
      );
    default: {
      const unhandled: never = step;
      return unhandled;
    }
  }
}

function FlowNotice({ notice }: { readonly notice: SharedContextFlow.Notice | null }) {
  return notice === null ? null : (
    <Notice message={notice.text} tone={notice.tone === "error" ? "danger" : "default"} />
  );
}

function FlowForm(props: {
  readonly form: SharedContextPanel.PanelForm;
  readonly pages: ReadonlyArray<SharedContextPanel.PanelAction>;
  readonly notice: SharedContextFlow.Notice | null;
  readonly environments: ReadonlyArray<SharedContextFlow.EnvironmentAccess>;
  readonly pending: boolean;
  readonly onSubmit: (values: Readonly<Record<string, string>>) => void;
  readonly onMore: (intent: SharedContextPanel.PanelAction) => void;
}) {
  const [values, setValues] = useState(() => SharedContextPanel.initialValues(props.form));
  const change = (name: string, value: string) =>
    setValues((current) => ({ ...current, [name]: value }));
  const picker = props.form.fields.some((field) => field.name === "environment")
    ? SharedContextFlow.folderPicker(props.environments, values.environment ?? "")
    : null;
  return (
    <View className="gap-5">
      <AppText textRole="footnote" className="text-foreground-muted">
        {props.form.description}
      </AppText>
      {props.form.fields.map((field) =>
        field.kind === "choice" ? (
          <SettingsSection key={field.name} title={field.label}>
            {(field.choices ?? []).map((option, index) => (
              <ListChoiceRow
                key={option.value}
                label={option.label}
                selected={values[field.name] === option.value}
                separated={index > 0}
                disabled={props.pending}
                onPress={() => change(field.name, option.value)}
              />
            ))}
          </SettingsSection>
        ) : field.kind === "time" ? (
          <View key={field.name} className="gap-2">
            <AppText textRole="footnote" className="px-2 font-cocode-medium text-foreground-muted">
              {field.label}
            </AppText>
            <DateTimePicker
              value={wallClock(values[field.name] ?? field.value)}
              mode="time"
              display={Platform.OS === "ios" ? "spinner" : "default"}
              presentation="inline"
              disabled={props.pending}
              onValueChange={(_, selected) =>
                change(
                  field.name,
                  `${String(selected.getHours()).padStart(2, "0")}:${String(selected.getMinutes()).padStart(2, "0")}`,
                )
              }
            />
          </View>
        ) : (
          <View key={field.name} className="gap-2">
            <AppText textRole="footnote" className="px-2 font-cocode-medium text-foreground-muted">
              {field.label}
            </AppText>
            <AppTextInput
              accessibilityLabel={field.label}
              value={values[field.name] ?? ""}
              onChangeText={(value) => change(field.name, value)}
              editable={!props.pending}
              multiline={field.kind === "multiline"}
              keyboardType={field.kind === "number" ? "decimal-pad" : "default"}
              autoCapitalize={field.kind === "multiline" ? "sentences" : "none"}
              autoCorrect={field.kind === "multiline"}
            />
            {field.name !== "path" || picker === null ? null : picker.kind === "typed" ? (
              <AppText textRole="footnote" className="px-2 text-foreground-muted">
                {picker.reason}
              </AppText>
            ) : (
              <FolderSuggestions
                environmentId={picker.environmentId}
                path={values[field.name] ?? ""}
                disabled={props.pending}
                onChoose={(path) => change(field.name, path)}
              />
            )}
          </View>
        ),
      )}
      {props.pages.length === 0 ? null : (
        <View className="flex-row flex-wrap gap-2">
          {props.pages.map((page) => (
            <ControlPill
              key={page.label}
              variant="pill"
              label={page.label}
              disabled={props.pending}
              onPress={() => props.onMore(page)}
            />
          ))}
        </View>
      )}
      <FlowNotice notice={props.notice} />
      <Button
        label={props.form.submitLabel}
        tone="primary"
        loading={props.pending}
        fullWidth
        onPress={() => props.onSubmit(values)}
      />
    </View>
  );
}

function FolderSuggestions(props: {
  readonly environmentId: EnvironmentId;
  readonly path: string;
  readonly disabled: boolean;
  readonly onChoose: (path: string) => void;
}) {
  const m = useMessages();
  const loadBrowse = useAtomQueryRunner(filesystemEnvironment.browse, { reportFailure: false });
  const [controller] = useState(() =>
    createFolderBrowseController(
      async ({ environmentId, partialPath, signal }) => {
        const result = await loadBrowse({ environmentId, input: { partialPath } }, { signal });
        return result._tag === "Success"
          ? { ok: true, entries: result.value.entries }
          : { ok: false, error: formatEnvironmentQueryError(result.cause, m) };
      },
      undefined,
      m,
    ),
  );
  const browse = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- fences debounced remote browse RPCs to sheet open lifecycle
  useEffect(() => {
    controller.open();
    return () => controller.dismiss();
  }, [controller]);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- drives debounced remote browse RPC when target environment or path changes
  useEffect(() => {
    controller.update(props.environmentId, props.path);
  }, [controller, props.environmentId, props.path]);

  if (browse.error !== null)
    return (
      <AppText textRole="footnote" className="px-2 text-foreground-muted">
        {browse.error}
      </AppText>
    );
  if (browse.entries.length === 0) return null;
  return (
    <SettingsSection>
      {browse.entries.map((entry, index) => (
        <View
          key={entry.fullPath}
          className={index > 0 ? "border-t border-border-subtle" : undefined}
        >
          <ListActionRow
            icon="folder"
            label={entry.fullPath}
            disabled={props.disabled}
            onPress={() => props.onChoose(entry.fullPath)}
          />
        </View>
      ))}
    </SettingsSection>
  );
}

function wallClock(value: string): Date {
  const [hours = 0, minutes = 0] = value.split(":").map(Number);
  const time = new Date();
  time.setHours(hours, minutes, 0, 0);
  return time;
}

function PagedText({ text }: { readonly text: string }) {
  const [page, setPage] = useState(0);
  const pages = SharedContextPanel.reviewTextPages(text);
  return (
    <View className="gap-3">
      <AppText selectable textRole="body" className="text-foreground">
        {pages[page] ?? ""}
      </AppText>
      {pages.length > 1 ? (
        <View className="flex-row flex-wrap items-center gap-2">
          <Button
            label={SharedContextPage.LABELS.previous}
            disabled={page === 0}
            onPress={() => setPage(page - 1)}
          />
          <AppText textRole="footnote" className="text-foreground-muted">
            {SharedContextPage.LABELS.pageOf(page + 1, pages.length)}
          </AppText>
          <Button
            label={SharedContextPage.LABELS.next}
            disabled={page + 1 >= pages.length}
            onPress={() => setPage(page + 1)}
          />
        </View>
      ) : null}
    </View>
  );
}
