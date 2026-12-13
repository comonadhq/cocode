import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  cancelEnvironmentSpeechModelDownload,
  installEnvironmentSpeechModel,
  selectEnvironmentSpeechModel,
} from "@cocode/client-runtime/voice-input";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type EnvironmentSpeechModel,
  type SpeechBenchmarkTier,
} from "@cocode/contracts";
import { chooseSetupSpeechModel, speechModelDownloadPercent } from "@cocode/shared/speech";
import { AsyncResult } from "effect/reactivity";
import { type ReactNode, useEffect, useState } from "react";
import { Platform, Text as NativeText, View } from "react-native";
import { useFormattingLocale } from "../../i18n/formattingLocale";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListRow } from "../../components/ui/ListRow";
import { Progress } from "../../components/ui/Progress";
import { formatBytes } from "../../lib/formatBytes";
import { useEnvironmentScope } from "../../state/session";
import {
  runSpeech,
  voiceConnectionAtom,
  voiceSpeechBenchmarksAtom,
  voiceSpeechModelsAtom,
  voiceSpeechStatusAtom,
} from "../voice-input/voiceDestination";

const isDownloading = (model: EnvironmentSpeechModel) =>
  model.state === "downloading" || model.state === "verifying";

export function useVoiceModels(environmentId: EnvironmentId, label: string) {
  const connection = useAtomValue(voiceConnectionAtom(environmentId));
  const statusAtom = voiceSpeechStatusAtom(environmentId);
  const modelsAtom = voiceSpeechModelsAtom(environmentId);
  const status = AsyncResult.getOrElse(useAtomValue(statusAtom), () => null);
  const modelsResult = useAtomValue(modelsAtom);
  const refreshStatus = useAtomRefresh(statusAtom);
  const refreshModels = useAtomRefresh(modelsAtom);
  const canManage = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [requested, setRequested] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const models = AsyncResult.getOrElse(modelsResult, () => null)?.models ?? [];
  const downloading = requested !== null || models.some(isDownloading);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- polls the environment's download progress while one runs
  useEffect(() => {
    if (!downloading) return;
    const timer = setInterval(refreshModels, 1_000);
    return () => clearInterval(timer);
  }, [downloading, refreshModels]);

  const run = async (title: string, work: () => Promise<unknown>, downloadId?: string) => {
    if (downloadId) setRequested(downloadId);
    else setBusy(true);
    try {
      await work();
    } catch (error) {
      Dialog.alert(title, error instanceof Error ? error.message : String(error));
    }
    if (downloadId) setRequested(null);
    else setBusy(false);
    refreshModels();
    refreshStatus();
  };
  const ready = connection !== null && status?.supported === true;
  return {
    connection,
    status,
    models,
    loading:
      modelsResult._tag === "Initial" ||
      (AsyncResult.isFailure(modelsResult) && modelsResult.waiting),
    failed: AsyncResult.isFailure(modelsResult) && !modelsResult.waiting,
    retry: refreshModels,
    canManage,
    requested,
    busy,
    downloading,
    label,
    download: (model: EnvironmentSpeechModel) => {
      if (!ready) return;
      Dialog.confirm({
        title: `Download ${model.name}?`,
        message: `${label} will download ${formatBytes(model.size)} and use it as its transcription model.`,
        confirmText: "Download",
        onConfirm: () =>
          void run(
            "Could not download the model",
            () => runSpeech(installEnvironmentSpeechModel(connection, model.id)),
            model.id,
          ),
      });
    },
    select: (model: EnvironmentSpeechModel) => {
      if (!ready || model.active) return;
      void run("Could not select the model", () =>
        runSpeech(selectEnvironmentSpeechModel(connection, model.id)),
      );
    },
    cancel: (model: EnvironmentSpeechModel) => {
      if (!ready) return;
      void run("Could not cancel the download", () =>
        runSpeech(cancelEnvironmentSpeechModelDownload(connection, model.id)),
      );
    },
  };
}

export type VoiceModels = ReturnType<typeof useVoiceModels>;

const languageNames = new Map<string, Intl.DisplayNames>();
export function languageLabel(code: string, locale: string) {
  if (!code || typeof Intl.DisplayNames !== "function") return code.toUpperCase();
  let names = languageNames.get(locale);
  if (!names) {
    names = new Intl.DisplayNames(locale, { type: "language" });
    languageNames.set(locale, names);
  }
  return names.of(code) ?? code.toUpperCase();
}

function ModelStats(props: {
  readonly model: EnvironmentSpeechModel;
  readonly language: string;
  readonly tier: SpeechBenchmarkTier | undefined;
}) {
  const { model, language } = props;
  const locale = useFormattingLocale();
  const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const data = model.benchmark;
  const speed = props.tier ? data?.secondsPer30s[props.tier] : undefined;
  const code = !data
    ? undefined
    : data.accuracy[language]
      ? language
      : (model.languages.find((candidate) => data.accuracy[candidate]) ?? model.languages[0]);
  const score = code ? data?.accuracy[code] : undefined;
  const parts: ReadonlyArray<readonly [string, ReactNode]> = [
    ...(code && score
      ? ([
          [
            "score",
            <>
              {languageLabel(code, locale)}{" "}
              <Text className="font-cocode-medium text-foreground">{score.grade}</Text> (
              {decimal.format(score.errorPercent)}% error)
            </>,
          ],
        ] as const)
      : []),
    ...(speed != null
      ? ([
          [
            "speed",
            <>
              <Text className="font-cocode-medium text-foreground">{decimal.format(speed)} s</Text>{" "}
              / 30 s
            </>,
          ],
        ] as const)
      : []),
    ...(model.languages.length > 1
      ? ([
          [
            "languages",
            <>
              <SymbolView
                name="globe"
                size={13}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
                weight="regular"
              />{" "}
              {model.languages.length}
            </>,
          ],
        ] as const)
      : score
        ? []
        : ([["languages", languageLabel(model.languages[0] ?? "", locale)]] as const)),
    ["size", formatBytes(model.size)],
  ];
  return (
    <Text textRole="footnote" className="text-foreground-muted tabular-nums">
      {parts.map(([key, part], index) => (
        <NativeText key={key}>
          {index > 0 ? " · " : null}
          {part}
        </NativeText>
      ))}
    </Text>
  );
}

function DownloadedGlyph() {
  return (
    <View className="size-6">
      <SymbolView
        name="tray.and.arrow.down"
        size={Platform.OS === "android" ? 24 : 22}
        tintColorClassName="accent-icon"
        type="monochrome"
        weight="regular"
      />
      <View className="absolute -right-1.5 -bottom-1 size-3.5 items-center justify-center rounded-full bg-primary ring-2 ring-grouped-card">
        <SymbolView
          name="checkmark"
          size={9}
          tintColorClassName="accent-primary-foreground"
          type="monochrome"
          weight="bold"
        />
      </View>
    </View>
  );
}

export function VoiceModelRow(props: {
  readonly model: EnvironmentSpeechModel;
  readonly voice: VoiceModels;
  readonly separated: boolean;
  readonly language: string;
}) {
  const { model, voice, separated } = props;
  const tier = voice.status?.supported ? voice.status.benchmarkTier : undefined;
  const meta = <ModelStats model={model} language={props.language} tier={tier} />;
  if (model.state === "installed")
    return (
      <ListChoiceRow
        leading={<DownloadedGlyph />}
        label={model.name}
        description={model.description}
        meta={meta}
        selected={model.active}
        separated={separated}
        disabled={!voice.canManage || voice.busy || voice.downloading}
        onPress={() => voice.select(model)}
      />
    );
  const percent =
    model.downloaded === undefined
      ? undefined
      : speechModelDownloadPercent(model.downloaded, model.size);
  if (isDownloading(model) || voice.requested === model.id)
    return (
      <View className={separated ? "border-t border-border-subtle" : ""}>
        <ListActionRow
          icon="xmark"
          label={model.name}
          description={
            model.state === "verifying"
              ? "Verifying download…"
              : `${percent ?? 0}% downloaded · Tap to cancel`
          }
          disabled={!voice.canManage || voice.busy}
          onPress={() => voice.cancel(model)}
        />
        <Progress
          className="bg-grouped-card px-4 pb-3"
          percent={model.state === "verifying" ? undefined : percent}
          label={`${model.name} download progress`}
        />
      </View>
    );
  return (
    <View className={separated ? "border-t border-border-subtle" : ""}>
      <ListActionRow
        icon="tray.and.arrow.down"
        label={model.name}
        description={model.description}
        meta={meta}
        disabled={!voice.canManage || voice.busy || voice.downloading}
        onPress={() => voice.download(model)}
      />
    </View>
  );
}

export function LocalModelChoice(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const navigation = useNavigation();
  const voice = useVoiceModels(props.environmentId, props.label);
  const { status } = voice;
  const open = () =>
    navigation.navigate("SettingsVoiceModels", { environmentId: props.environmentId });
  if (!voice.connection || !status || !status.supported)
    return (
      <ListChoiceRow
        label="Local model"
        description={
          !voice.connection
            ? "Not available on this environment"
            : status?.supported === false
              ? status.reason
              : "Checking…"
        }
        selected={props.selected}
        disabled
        onPress={() => {}}
      />
    );

  const active = status.state === "missing-model" ? null : status;
  const pending = voice.models.find(isDownloading);
  return (
    <ListRow
      label={active?.model ?? "Local model"}
      description={
        pending
          ? pending.state === "verifying"
            ? `Verifying ${pending.name}…`
            : `Downloading ${pending.name} · ${speechModelDownloadPercent(pending.downloaded ?? 0, pending.size)}%`
          : active
            ? `Local model · ${formatBytes(active.size)}`
            : voice.canManage
              ? "No model installed · Choose one to download"
              : `No model installed · Add one using CoCode on ${props.label}`
      }
      selected={props.selected}
      onPress={() => {
        if (!props.selected) props.onSelect();
        if (props.selected || !active) open();
      }}
    />
  );
}

export const deviceSpeechLanguage = () =>
  new Intl.Locale(new Intl.DateTimeFormat().resolvedOptions().locale).language;

export function VoiceStatusRow(props: Parameters<typeof ListRowLayout>[0]) {
  return (
    <View accessible className="bg-grouped-card">
      <ListRowLayout {...props} />
    </View>
  );
}

export function EnvironmentVoiceStatus(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const navigation = useNavigation();
  const voice = useVoiceModels(props.environmentId, props.label);
  const { status } = voice;
  const language = deviceSpeechLanguage();
  const openModels = () =>
    navigation.navigate("SettingsVoiceModels", { environmentId: props.environmentId });
  if (!voice.connection || !status || !status.supported)
    return (
      <VoiceStatusRow
        label="Local model"
        description={
          !voice.connection
            ? "Not available on this environment"
            : status?.supported === false
              ? status.reason
              : "Checking…"
        }
      />
    );
  const pending = voice.models.find(
    (model) => isDownloading(model) || voice.requested === model.id,
  );
  if (pending)
    return <VoiceModelRow model={pending} voice={voice} separated={false} language={language} />;
  // The polled list sees a model chosen elsewhere before the status is asked again.
  const active =
    voice.models.find((model) => model.active && model.state === "installed")?.name ??
    (status.state !== "missing-model" ? status.model : undefined);
  if (active !== undefined)
    return <ListRow label={active} description={`Ready on ${props.label}`} onPress={openModels} />;
  if (!voice.canManage)
    return (
      <VoiceStatusRow
        label="Local model"
        description={`No model installed · Add one using CoCode on ${props.label}`}
      />
    );
  return (
    <RecommendedModelRow
      environmentId={props.environmentId}
      voice={voice}
      selectedModelId={status.modelId}
      benchmarkTier={status.benchmarkTier}
      language={language}
      onChoose={openModels}
    />
  );
}

function RecommendedModelRow(props: {
  readonly environmentId: EnvironmentId;
  readonly voice: VoiceModels;
  readonly selectedModelId: string;
  readonly benchmarkTier: SpeechBenchmarkTier;
  readonly language: string;
  readonly onChoose: () => void;
}) {
  const locale = useFormattingLocale();
  const catalog = AsyncResult.getOrElse(
    useAtomValue(voiceSpeechBenchmarksAtom(props.environmentId)),
    () => null,
  );
  const choice = catalog
    ? chooseSetupSpeechModel(catalog.models, {
        selectedModelId: props.selectedModelId,
        intent: "auto",
        preferred: [props.language],
        benchmarkTier: props.benchmarkTier,
      })
    : undefined;
  if (!choice)
    return (
      <ListRow
        label="Local model"
        description="No model installed · Choose one to download"
        onPress={props.onChoose}
      />
    );
  const size = formatBytes(choice.model.size);
  return (
    <ListActionRow
      icon="tray.and.arrow.down"
      label={`Download ${choice.model.name}`}
      description={
        choice.language
          ? `Recommended for ${languageLabel(choice.language, locale)} · ${size}`
          : size
      }
      disabled={props.voice.busy || props.voice.downloading}
      onPress={() => props.voice.download(choice.model)}
    />
  );
}
