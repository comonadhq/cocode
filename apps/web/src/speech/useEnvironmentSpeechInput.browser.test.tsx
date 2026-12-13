import { useLayoutEffect } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { PreparedConnection } from "@cocode/client-runtime/connection";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type EnvironmentSpeechModel,
  type ProjectId,
  type SpeechCustomWords,
  type SpeechPostProcessingOptions,
  type SpeechTranscriptionOptions,
} from "@cocode/contracts";

import { act, render, stubGlobal } from "../../test/render";
import { VoiceInputSetup } from "../components/chat/VoiceInputSetup";
import { GlobalVoiceInputIndicator } from "../components/chat/GlobalVoiceInputIndicator";
import type { createBrowserVoiceInputPlatform } from "./browserVoiceInput";
import { useEnvironmentSpeechInput } from "./useEnvironmentSpeechInput";
import {
  chooseAudioDestination,
  chooseTranscriptCleanup,
  bindAudioGrant,
  pendingCloudAudioChoice,
} from "./voiceConsent";
import { writeBrowserClientSettings } from "../clientPersistenceStorage";

const mocks = vi.hoisted(() => ({
  voice: undefined as unknown as ReturnType<typeof useEnvironmentSpeechInput>,
  settings: {} as Record<string, unknown>,
  connected: new Set<string>(),
  voiceCapable: new Set<string>(),
  cloudVoiceCapable: new Set<string>(),
  canDictate: new Set<string>(),
  prepared: new Map<string, unknown>(),
  primaryEnvironmentId: "primary-env",
  statusRequests: [] as string[],
  statusUnavailable: false,
  modelState: "ready" as "ready" | "missing-model",
  statusModelId: "test-model",
  models: [] as EnvironmentSpeechModel[],
  catalogOffline: false,
  download: vi.fn<(modelId: string) => Promise<boolean | void>>(),
  selected: [] as string[],
  selectionFails: false,
  platforms: [] as string[],
  microphoneRequests: [] as string[],
  transcribeCalls: [] as string[],
  cleanupCalls: [] as string[],
  cleanupDraft: vi.fn(),
  cleanupOptions: [] as SpeechPostProcessingOptions[],
  recordingOptions: [] as SpeechTranscriptionOptions[],
  projectWords: {} as Record<string, SpeechCustomWords>,
  transcripts: [] as Array<string | Error>,
  committed: vi.fn(),
  draft: "",
  appleSpeech: false,
}));

vi.mock("../state/session", () => ({
  useEnvironmentScope: (id: string) => mocks.canDictate.has(id),
  readEnvironmentScope: (id: string) => mocks.canDictate.has(id),
  readPreparedConnection: (id: string) =>
    mocks.connected.has(id) ? (mocks.prepared.get(id) ?? null) : null,
  usePreparedConnection: (environmentId: string | null) => {
    if (!environmentId || !mocks.connected.has(environmentId)) return Option.none();
    let prepared = mocks.prepared.get(environmentId);
    if (!prepared) {
      prepared = { environmentId, label: environmentId };
      mocks.prepared.set(environmentId, prepared);
    }
    return Option.some(prepared);
  },
}));
vi.mock("../state/environments", () => ({
  usePrimaryEnvironmentId: () => mocks.primaryEnvironmentId,
  useEnvironment: (environmentId: string | null) =>
    environmentId && mocks.connected.has(environmentId)
      ? {
          environmentId,
          serverConfig: {
            environment: {
              capabilities: {
                voiceTranscription: mocks.voiceCapable.has(environmentId),
                cloudVoiceTranscription: mocks.cloudVoiceCapable.has(environmentId),
              },
            },
          },
        }
      : null,
}));
vi.mock("../hooks/useSettings", () => ({
  updateClientSettings: vi.fn(),
  getClientSettings: () => ({ ...DEFAULT_CLIENT_SETTINGS, ...mocks.settings }),
  isClientSettingsHydrated: () => true,
  useClientSettingsHydrated: () => true,
  useClientSettings: (selector?: (settings: Record<string, unknown>) => unknown) => {
    const settings = { ...DEFAULT_CLIENT_SETTINGS, ...mocks.settings };
    return selector ? selector(settings) : settings;
  },
  useEnvironmentSettings: (
    environmentId: string,
    selector: (settings: Record<string, unknown>) => unknown,
  ) =>
    selector({
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: Object.fromEntries(
        Object.entries(environmentId === THREAD_ENV ? mocks.projectWords : {}).map(
          ([projectId, words]) => [projectId, { speechProjectCustomWords: words }],
        ),
      ),
    }),
}));
vi.mock("./runEnvironmentSpeech", () => ({ runEnvironmentSpeech: Effect.runPromise }));
vi.mock("../components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("@cocode/client-runtime/voice-input", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@cocode/client-runtime/voice-input")>()),
  getEnvironmentSpeechStatus: (prepared: PreparedConnection) =>
    Effect.sync(() => {
      mocks.statusRequests.push(prepared.environmentId);
      if (mocks.statusUnavailable) throw new Error("Temporarily offline");
      return {
        supported: true,
        state: mocks.modelState,
        modelId: mocks.statusModelId,
        model: "Test",
        size: 1,
        supportsStreaming: false,
        supportsTranslation: false,
        acceleration: "auto",
        modelUnloadTimeout: "min_15",
        gpuDevices: [],
        benchmarkTier: "cpu",
      };
    }),
  downloadEnvironmentSpeechModel: (_prepared: PreparedConnection, modelId: string) =>
    Effect.promise(async () => {
      const cancelled = await mocks.download(modelId);
      return { models: mocks.models, cancelled: cancelled ?? false };
    }),
  selectEnvironmentSpeechModel: (_prepared: PreparedConnection, modelId: string) =>
    Effect.sync(() => {
      mocks.selected.push(modelId);
      if (mocks.selectionFails) throw new Error("selection failed");
      mocks.statusModelId = modelId;
      return { models: mocks.models };
    }),
  getEnvironmentSpeechModels: vi.fn(() =>
    Effect.sync(() => {
      if (mocks.catalogOffline) throw new Error("Catalog offline");
      return { models: mocks.models };
    }),
  ),
  postProcessEnvironmentTranscript: (
    prepared: PreparedConnection,
    transcript: string,
    draft: unknown,
    options: SpeechPostProcessingOptions,
  ) =>
    Effect.sync(() => {
      mocks.cleanupCalls.push(prepared.environmentId);
      mocks.cleanupDraft(draft);
      mocks.cleanupOptions.push(options);
      return { text: `Cleaned ${transcript}` };
    }),
}));
vi.mock("./appleSpeech", () => ({
  useAppleSpeechLocales: () => (mocks.appleSpeech ? ["en-US"] : []),
}));
vi.mock("./browserVoiceInput", () => ({
  createAppleSpeechVoiceInputPlatform: (
    input: Omit<Parameters<typeof createBrowserVoiceInputPlatform>[0], "prepared">,
  ) => mockPlatform("apple-speech", input),
  createBrowserVoiceInputPlatform: (input: Parameters<typeof createBrowserVoiceInputPlatform>[0]) =>
    mockPlatform(input.prepared.environmentId, input),
}));

function mockPlatform(
  environmentId: string,
  input: Omit<Parameters<typeof createBrowserVoiceInputPlatform>[0], "prepared">,
) {
  mocks.platforms.push(environmentId);
  return {
    recorder: {
      uri: `blob:${environmentId}`,
      prepareToRecordAsync: async () => {
        mocks.microphoneRequests.push(environmentId);
      },
      record() {},
      stop: async () => {},
    },
    transcriber: {
      prepare: async () => {
        mocks.recordingOptions.push(input.getTranscriptionOptions());
        return {
          locale: "en",
          transcribe: async () => {
            mocks.transcribeCalls.push(
              input.cloudProvider
                ? `${[input.cloudProvider, (input as { cloudModel?: string }).cloudModel].filter(Boolean).join(":")} via ${environmentId}`
                : environmentId,
            );
            const next = mocks.transcripts.shift() ?? "dictated";
            if (next instanceof Error) throw next;
            return next;
          },
        };
      },
    },
    cancelRecording() {},
    deleteRecording() {},
  };
}

const THREAD_ENV = "thread-env";

function setup(options: { readonly destination?: string | null } = {}) {
  mocks.settings = {};
  setDestination(options.destination ?? null);
  if (!options.destination) localStorage.removeItem("cocode:voice-audio-grant:v1");
  chooseTranscriptCleanup(false);
  mocks.primaryEnvironmentId = "primary-env";
  mocks.connected = new Set(["primary-env", THREAD_ENV, "env-a", "env-b"]);
  mocks.voiceCapable = new Set(["primary-env", THREAD_ENV, "env-a", "env-b"]);
  mocks.cloudVoiceCapable.clear();
  mocks.canDictate = new Set(mocks.voiceCapable);
  mocks.prepared.clear();
  mocks.statusRequests = [];
  mocks.statusUnavailable = false;
  mocks.modelState = "ready";
  mocks.statusModelId = "test-model";
  mocks.models = [];
  mocks.catalogOffline = false;
  mocks.download.mockReset();
  mocks.selected = [];
  mocks.selectionFails = false;
  mocks.platforms = [];
  mocks.microphoneRequests = [];
  mocks.transcribeCalls = [];
  mocks.cleanupCalls = [];
  mocks.cleanupDraft.mockClear();
  mocks.cleanupOptions = [];
  mocks.recordingOptions = [];
  mocks.projectWords = {};
  mocks.transcripts = [];
  mocks.committed.mockClear();
  mocks.draft = "";
  mocks.appleSpeech = false;
}

function setDestination(environmentId: string | null) {
  chooseAudioDestination(
    environmentId ? { kind: "environment", environmentId: environmentId as EnvironmentId } : null,
  );
}

function Probe(props: {
  readonly projectId?: string;
  readonly projectName?: string;
  readonly cleanup?: boolean;
  readonly showWizard?: boolean;
  readonly ownerKey?: string;
  readonly label?: string;
  readonly persistentDraft?: {
    readonly readStoredText: () => string | null;
    readonly commitStoredText: (text: string) => void;
    readonly open: () => void;
  };
}) {
  const value = useEnvironmentSpeechInput({
    environmentId: THREAD_ENV as EnvironmentId,
    projectId: props.projectId as ProjectId | undefined,
    projectName: props.projectName,
    cleanup: props.cleanup,
    ownerKey: props.ownerKey ?? "draft",
    label: props.label,
    persistentDraft: props.persistentDraft,
    readDraft: () => ({
      text: mocks.draft,
      selection: { start: mocks.draft.length, end: mocks.draft.length },
    }),
    commitDraft: mocks.committed,
  });
  useLayoutEffect(() => {
    mocks.voice = value;
  });
  return props.showWizard ? (
    <VoiceInputSetup
      {...value.setup}
      environmentId={value.transcriptionEnvironmentId}
      status={value.status}
      onOpenChange={value.setup.setOpen}
      onRetryCatalog={value.setup.retryCatalog}
      onDownload={value.setup.download}
      onCancelDownload={value.setup.cancelDownload}
      onStartRecording={value.setup.startRecording}
    />
  ) : null;
}

function expectNoAudioSent() {
  expect(mocks.platforms).toEqual([]);
  expect(mocks.microphoneRequests).toEqual([]);
  expect(mocks.transcribeCalls).toEqual([]);
  expect(mocks.statusRequests).toEqual([]);
}

it.each([
  ["nothing is configured", {}],
  ["a legacy transcription host is configured", { voiceTranscriptionEnvironmentId: "env-a" }],
])("opens destination setup without sending audio when %s", async (_, legacy) => {
  setup();
  mocks.settings = { ...legacy, speechSilenceFiltering: true };
  await using screen = await render(<Probe />);
  // The composer mic and the dictation shortcut both gate on this.
  expect(mocks.voice.available).toBe(true);
  await act(() => mocks.voice.start());
  expect(screen.router?.state.location).toMatchObject({
    pathname: "/settings/voice",
    hash: "voice-transcription-destination",
  });
  expectNoAudioSent();
  expect(mocks.committed).not.toHaveBeenCalled();
  expect(mocks.voice.state.phase).toBe("idle");
  expect(mocks.voice.transcriptionEnvironmentId).toBeNull();
  expect(localStorage.getItem("cocode:voice-audio-grant:v1")).toBeNull();
});

it.each([true, false])(
  "sends audio with silence filtering %s only to the chosen environment",
  async (speechSilenceFiltering) => {
    setup({ destination: "env-a" });
    mocks.settings = { speechSilenceFiltering };
    await using _screen = await render(<Probe />);
    expect(mocks.voice.transcriptionEnvironmentId).toBe("env-a");
    await act(() => mocks.voice.start());
    expect(mocks.voice.state.phase).toBe("recording");
    await act(() => mocks.voice.stop());
    expect(
      new Set([...mocks.platforms, ...mocks.microphoneRequests, ...mocks.transcribeCalls]),
    ).toEqual(new Set(["env-a"]));
    expect(mocks.statusRequests.every((id) => id === "env-a")).toBe(true);
    expect(mocks.recordingOptions[0]?.speechSilenceFiltering).toBe(speechSilenceFiltering);
    expect(mocks.cleanupCalls).toEqual([]);
    expect(mocks.committed).toHaveBeenCalledExactlyOnceWith("dictated", expect.anything());
  },
);

it.each([
  ["is disconnected", () => mocks.connected.delete("env-a")],
  ["cannot operate", () => mocks.canDictate.delete("env-a")],
  ["does not support transcription", () => mocks.voiceCapable.delete("env-a")],
])(
  "does not fall back to another environment when the chosen one %s",
  async (_, breakDestination) => {
    setup({ destination: "env-a" });
    breakDestination();
    await using _screen = await render(<Probe />);
    await act(() => mocks.voice.start());
    expectNoAudioSent();
    expect(mocks.voice.available).toBe(false);
  },
);

it.each([
  ["revoked", null],
  ["moved to another environment", "env-b"],
  ["renewed for the same environment", "env-a"],
])("abandons an in-progress recording when consent is %s", async (_, next) => {
  setup({ destination: "env-a" });
  await using screen = await render(<Probe />);
  await act(() => mocks.voice.start());
  expect(mocks.voice.state.phase).toBe("recording");
  setDestination(next);
  await screen.rerender(<Probe />);
  if (next === null) expect(mocks.voice.available).toBe(false);
  expect(mocks.voice.state.phase).toBe("idle");
  await act(() => mocks.voice.stop());
  expect(mocks.transcribeCalls).toEqual([]);
  expect(mocks.committed).not.toHaveBeenCalled();
});

it("keeps a recording with its original draft when another thread's editor is shown", async () => {
  setup({ destination: "env-a" });
  const persistentDraft = { readStoredText: () => "", commitStoredText: vi.fn(), open: vi.fn() };
  await using screen = await render(<Probe ownerKey="first" persistentDraft={persistentDraft} />);
  await act(() => mocks.voice.start());
  expect(mocks.voice.state.phase).toBe("recording");

  await screen.rerender(<Probe ownerKey="second" />);
  expect(mocks.voice.state.phase).toBe("idle");
  expect(mocks.voice.available).toBe(false);
  await act(() => mocks.voice.start());
  expect(mocks.microphoneRequests).toEqual(["env-a"]);

  await screen.rerender(<Probe ownerKey="first" persistentDraft={persistentDraft} />);
  expect(mocks.voice.state.phase).toBe("recording");
  await act(() => mocks.voice.stop());
  expect(mocks.committed).toHaveBeenCalledExactlyOnceWith("dictated", expect.anything());
  expect(persistentDraft.commitStoredText).not.toHaveBeenCalled();
});

it("finishes a retained recording from another view with its original cleanup environment", async () => {
  setup({ destination: "env-a" });
  chooseTranscriptCleanup(true);
  mocks.draft = "Original draft";
  const persistentDraft = {
    readStoredText: () => "Original draft",
    commitStoredText: vi.fn(),
    open: vi.fn(),
  };
  const renderViews = (settingsOpen: boolean) => (
    <>
      <GlobalVoiceInputIndicator hidden={settingsOpen} />
      {settingsOpen ? (
        <GlobalVoiceInputIndicator />
      ) : (
        <Probe ownerKey="first" label="First thread" persistentDraft={persistentDraft} />
      )}
    </>
  );
  await using screen = await render(renderViews(false));
  await act(() => mocks.voice.start());
  expect(mocks.voice.draftHadText).toBe(true);
  await expect.element(page.getByRole("button", { name: "First thread" })).not.toBeInTheDocument();

  await screen.rerender(renderViews(true));
  await expect.element(page.getByRole("button", { name: "First thread" })).toBeVisible();
  await page.getByRole("button", { name: "Stop voice input" }).click();

  await vi.waitFor(() =>
    expect(persistentDraft.commitStoredText).toHaveBeenCalledExactlyOnceWith(
      "Original draft Cleaned dictated",
    ),
  );
  expect(mocks.transcribeCalls).toEqual(["env-a"]);
  expect(mocks.cleanupCalls).toEqual([THREAD_ENV]);
  expect(mocks.committed).not.toHaveBeenCalled();
});

it("[control:voice-draft-owner] drops background audio when its draft is discarded", async () => {
  setup({ destination: "env-a" });
  let draft: string | null = "";
  const persistentDraft = { readStoredText: () => draft, commitStoredText: vi.fn(), open: vi.fn() };
  const renderViews = (showDraft: boolean) => (
    <>
      <GlobalVoiceInputIndicator />
      {showDraft ? <Probe persistentDraft={persistentDraft} /> : null}
    </>
  );
  await using screen = await render(renderViews(true));
  await act(() => mocks.voice.start());
  await screen.rerender(renderViews(false));

  draft = null;
  const finish = page.getByRole("button", { name: "Stop voice input" });
  await finish.click();
  await expect.element(finish).not.toBeInTheDocument();
  expect(mocks.microphoneRequests).toEqual(["env-a"]);
  expect(mocks.transcribeCalls).toEqual([]);
  expect(persistentDraft.commitStoredText).not.toHaveBeenCalled();
});

it.each([true, false])(
  "transcribes on this Mac with Apple Speech, never an environment, when available is %s",
  async (available) => {
    setup();
    mocks.appleSpeech = available;
    chooseAudioDestination({ kind: "device" });
    await using _screen = await render(<Probe />);
    expect(mocks.voice.transcriptionEnvironmentId).toBeNull();
    expect(mocks.voice.available).toBe(available);
    await act(() => mocks.voice.start());
    if (!available) {
      expectNoAudioSent();
      return;
    }
    await act(() => mocks.voice.stop());
    expect(new Set([...mocks.platforms, ...mocks.transcribeCalls])).toEqual(
      new Set(["apple-speech"]),
    );
    expect(mocks.statusRequests).toEqual([]);
    expect(mocks.committed).toHaveBeenCalledExactlyOnceWith("dictated", expect.anything());
  },
);

it("keeps recording with Apple Speech into a retained draft when another editor is shown", async () => {
  setup();
  mocks.appleSpeech = true;
  chooseAudioDestination({ kind: "device" });
  const persistentDraft = {
    readStoredText: () => "Earlier text",
    commitStoredText: vi.fn(),
    open: vi.fn(),
  };
  const renderViews = (ownerKey: string) => (
    <>
      <Probe ownerKey={ownerKey} persistentDraft={persistentDraft} />
      <GlobalVoiceInputIndicator />
    </>
  );
  await using screen = await render(renderViews("thread-a"));
  await act(() => mocks.voice.start());
  expect(mocks.voice.state.phase).toBe("recording");
  await screen.rerender(renderViews("thread-b"));
  expect(mocks.voice.available).toBe(false);
  await page.getByRole("button", { name: "Stop voice input" }).click();
  await vi.waitFor(() =>
    expect(persistentDraft.commitStoredText).toHaveBeenCalledExactlyOnceWith(
      "Earlier text dictated",
    ),
  );
  expect(mocks.transcribeCalls).toEqual(["apple-speech"]);
  expect(mocks.committed).not.toHaveBeenCalled();
});

function catalogModel(
  id: string,
  languages: readonly string[],
  recommended: boolean,
): EnvironmentSpeechModel {
  return {
    id,
    name: id,
    description: "",
    size: 1,
    languages,
    accuracy: 0,
    speed: 0,
    recommended,
    supportsStreaming: false,
    supportsLanguageDetection: languages.length > 1,
    supportsTranslation: false,
    active: false,
    state: "downloadable",
  };
}

it.each([
  ["the browser prefers German", ["de-DE"], undefined, "auto"],
  ["the desktop exposes no locale methods", ["de-DE"], {}, "auto"],
  [
    "an older preload exposes only the OS locale",
    ["en-US"],
    { getSystemLocale: () => "de-DE" },
    "auto",
  ],
  [
    "the desktop OS prefers German",
    ["en-US"],
    { getPreferredSystemLanguages: () => ["de-DE"] },
    "auto",
  ],
  ["German is the chosen Voice language", ["en-US"], undefined, "de"],
])(
  "offers and downloads a German-capable model when %s",
  async (_, languages, bridge, speechLanguage) => {
    setup({ destination: "env-a" });
    mocks.settings = { speechLanguage };
    using _languages = vi.spyOn(navigator, "languages", "get").mockReturnValue(languages);
    using _bridge = stubGlobal("desktopBridge", bridge);
    const englishDefault = "handy-computer/parakeet-unified-en-0.6b-gguf";
    const german = "handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf";
    mocks.modelState = "missing-model";
    mocks.statusModelId = englishDefault;
    mocks.models = [
      { ...catalogModel(englishDefault, ["en"], true), active: true },
      catalogModel(german, ["en", "de", "fr"], true),
      catalogModel("handy-computer/canary-180m-flash-gguf", ["en", "de", "es", "fr"], true),
    ];
    mocks.download.mockResolvedValue(undefined);
    await using _screen = await render(<Probe />);
    await act(() => mocks.voice.start());
    expect(mocks.voice.setup.open).toBe(true);
    await act(() => mocks.voice.setup.download());
    expect(mocks.download).toHaveBeenCalledExactlyOnceWith(german);
    expect(mocks.voice.setup.model?.id).toBe(german);
  },
);

it.each([true, false])(
  "never downloads the English default when no German recommendation is available (catalog offline: %s)",
  async (offline) => {
    setup({ destination: "env-a" });
    mocks.settings = { speechLanguage: "de" };
    mocks.modelState = "missing-model";
    mocks.statusModelId = "english";
    mocks.models = [catalogModel("english", ["en"], true)];
    mocks.catalogOffline = offline;
    await using _screen = await render(<Probe showWizard />);
    await act(() => mocks.voice.start());
    const wizard = page.getByRole("dialog", { name: "Set up voice input" });
    const retry = wizard.getByRole("button", { name: "Retry loading models" });
    const download = wizard.getByRole("button", { name: "Download model" });
    await expect.element(wizard.getByRole("alert")).toBeVisible();
    await expect.element(download).not.toBeInTheDocument();
    if (offline) {
      mocks.catalogOffline = false;
      mocks.models.push(catalogModel("german", ["de"], true));
      // Another client can finish setup while the catalog is offline.
      mocks.modelState = "ready";
      const retryButton = retry.element();
      if (!(retryButton instanceof HTMLButtonElement))
        throw new Error("Expected the retry button.");
      retryButton.focus();
      await userEvent.keyboard("{Enter}");
      await expect.element(wizard.getByRole("heading", { name: "german" })).toBeVisible();
      await expect.element(download).toBeEnabled();
    }
    await expect.element(retry).not.toBeInTheDocument();
    expect(mocks.download).not.toHaveBeenCalled();
    expect(mocks.microphoneRequests).toEqual([]);
  },
);

it.each([
  [
    "selects the offered model once its download installed it",
    "installed",
    ["german"],
    null,
    false,
    "english",
  ],
  [
    "selects the downloaded model after another client changed the selection",
    "installed",
    ["german"],
    null,
    false,
    "german",
  ],
  [
    "does not advance a cancelled download when another model is ready",
    "downloadable",
    [],
    "The model is not ready. Try downloading it again.",
    true,
    "english",
  ],
  [
    "keeps setup open when an external cancellation leaves the weights installed",
    "installed",
    [],
    "The model is not ready. Try downloading it again.",
    true,
    "english",
  ],
  [
    "reports a failed selection apart from the download",
    "installed",
    ["german"],
    "The model downloaded, but this environment could not select it. Try again.",
    false,
    "english",
  ],
] as const)("%s", async (_, landedState, selected, error, cancelled, initialModelId) => {
  setup({ destination: "env-a" });
  using _languages = vi.spyOn(navigator, "languages", "get").mockReturnValue(["de-DE"]);
  mocks.selectionFails = error !== null && !cancelled;
  mocks.modelState = "missing-model";
  mocks.statusModelId = initialModelId;
  mocks.models = [catalogModel("english", ["en"], true), catalogModel("german", ["de"], true)];
  mocks.download.mockImplementation(async () => {
    mocks.models = [
      { ...mocks.models[0]!, state: "installed", active: true },
      { ...mocks.models[1]!, state: landedState, active: false },
    ];
    mocks.statusModelId = "english";
    mocks.modelState = "ready";
    return cancelled;
  });
  await using _screen = await render(<Probe />);
  await act(() => mocks.voice.start());
  expect(mocks.voice.setup.language).toBe("de");
  await act(() => mocks.voice.setup.download());
  expect(mocks.selected).toEqual(selected);
  expect(mocks.voice.setup.error).toBe(error);
  expect(mocks.voice.setup.downloading).toBe(false);
  expect(mocks.voice.setup.step).toBe(landedState === "installed" && !error ? 1 : 0);
});

it("[control:sync-fix-51764] reopens setup on a running download without abandoning it", async () => {
  setup({ destination: "env-a" });
  mocks.modelState = "missing-model";
  mocks.statusModelId = "english";
  const model = catalogModel("english", ["en"], true);
  mocks.models = [model];
  let finish = () => {};
  mocks.download.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = () => {
          mocks.models = [{ ...model, state: "installed", active: true }];
          mocks.modelState = "ready";
          resolve();
        };
      }),
  );
  await using _screen = await render(<Probe />);
  await act(() => mocks.voice.start());
  const download = mocks.voice.setup.download();
  await vi.waitFor(() => expect(mocks.voice.setup.downloading).toBe(true));
  await act(() => mocks.voice.setup.setOpen(false));
  await act(() => mocks.voice.start());
  expect(mocks.voice.setup.open).toBe(true);
  expect(mocks.voice.setup.downloading).toBe(true);
  expect(mocks.voice.setup.model?.id).toBe("english");
  await act(async () => {
    finish();
    await download;
  });
  await vi.waitFor(() => expect(mocks.voice.setup.step).toBe(1));
  expect(mocks.download).toHaveBeenCalledOnce();
  expect(mocks.voice.setup.downloading).toBe(false);
});

it("revokes across windows even before the storage event and survives stale preference writes", async () => {
  setup({ destination: "env-a" });
  await using _screen = await render(<Probe />);
  await act(() => mocks.voice.start());
  expect(mocks.voice.state.phase).toBe("recording");
  const other = document.createElement("iframe");
  document.body.append(other);
  try {
    const storage = other.contentWindow!.localStorage;
    const key = "cocode:voice-audio-grant:v1";
    const grant = JSON.parse(storage.getItem(key)!) as { id: string };
    const canSend = bindAudioGrant(grant.id);
    expect(canSend()).toBe(true);
    const saved = pendingCloudAudioChoice({
      kind: "cloud",
      provider: "openai",
      environmentId: EnvironmentId.make("env-a"),
    });
    expect(canSend()).toBe(true);
    storage.removeItem(key);
    saved();
    expect(storage.getItem(key)).toBeNull();
    expect(canSend()).toBe(false);
    writeBrowserClientSettings({ ...DEFAULT_CLIENT_SETTINGS, wordWrap: false });
    await vi.waitFor(() => expect(mocks.voice.transcriptionEnvironmentId).toBeNull());
    expect(mocks.voice.state.phase).toBe("idle");
    await act(() => mocks.voice.stop());
    expect(mocks.transcribeCalls).toEqual([]);
    setDestination("env-a");
    expect(canSend()).toBe(false);
  } finally {
    other.remove();
  }
});

it("sends audio to OpenRouter only under a device grant naming the exact model", async () => {
  setup();
  mocks.cloudVoiceCapable.add("env-b");
  const key = "cocode:voice-audio-grant:v1";
  const destination = { kind: "cloud", environmentId: "env-b", provider: "openrouter" };
  window.localStorage.setItem(key, JSON.stringify({ id: "no-model", destination }));
  {
    await using _screen = await render(<Probe />);
    await act(() => mocks.voice.start());
    expectNoAudioSent();
  }
  const model = "acme/transcribe-1";
  window.localStorage.setItem(
    key,
    JSON.stringify({ id: "model", destination: { ...destination, model } }),
  );
  await using _screen = await render(<Probe />);
  await act(() => mocks.voice.start());
  await act(() => mocks.voice.stop());
  expect(mocks.transcribeCalls).toEqual([`openrouter:${model} via env-b`]);
  expect(mocks.statusRequests).toEqual([]);
});

it("cleans text on a cloud-only draft environment only while cleanup is separately enabled", async () => {
  setup({ destination: "env-a" });
  mocks.voiceCapable.delete(THREAD_ENV);
  mocks.cloudVoiceCapable.add(THREAD_ENV);
  chooseTranscriptCleanup(true);
  const nearby = "x".repeat(1_024);
  mocks.draft = "unrelated private paragraph " + nearby;
  await using screen = await render(<Probe />);
  await act(() => mocks.voice.start());
  await act(() => mocks.voice.stop());
  expect(mocks.transcribeCalls).toEqual(["env-a"]);
  expect(mocks.cleanupCalls).toEqual([THREAD_ENV]);
  expect(mocks.cleanupDraft).toHaveBeenCalledExactlyOnceWith({
    text: nearby,
    selection: { start: nearby.length, end: nearby.length },
  });
  expect(mocks.committed).toHaveBeenCalledExactlyOnceWith(
    mocks.draft + " Cleaned dictated",
    expect.anything(),
  );

  await act(() => mocks.voice.start());
  chooseTranscriptCleanup(false);
  await screen.rerender(<Probe />);
  await act(() => mocks.voice.stop());
  expect(mocks.cleanupCalls).toHaveLength(1);
});

it("[control:sync-fix-52134-submit] delivers only the latest queued submission for a persistent draft after switching owners", async () => {
  setup({ destination: "env-a" });
  const submit = vi.fn();
  const staleSubmit = vi.fn();
  let storedDraft = "";
  const persistentDraft = {
    readStoredText: () => storedDraft,
    commitStoredText: (text: string) => {
      storedDraft = text;
    },
    open: vi.fn(),
  };
  await using screen = await render(
    <Probe ownerKey="thread-a" persistentDraft={persistentDraft} />,
  );
  await act(() => mocks.voice.start());
  expect(mocks.voice.state.phase).toBe("recording");
  await act(async () => {
    mocks.voice.submitAfterDictation(staleSubmit);
    mocks.voice.submitAfterDictation(submit);
    await screen.rerender(<Probe ownerKey="thread-b" persistentDraft={persistentDraft} />);
  });
  await vi.waitFor(() => expect(submit).toHaveBeenCalledExactlyOnceWith("dictated"));
  expect(staleSubmit).not.toHaveBeenCalled();
  expect(storedDraft).toBe("dictated");
});

it("[control:sync-fix-52134-gone] releases recording on owner switch when the stored draft has gone", async () => {
  setup({ destination: "env-a" });
  let storedDraft: string | null = "";
  const persistentDraft = {
    readStoredText: () => storedDraft,
    commitStoredText: vi.fn(),
    open: vi.fn(),
  };
  await using screen = await render(
    <Probe ownerKey="thread-a" persistentDraft={persistentDraft} />,
  );
  await act(() => mocks.voice.start());
  expect(mocks.voice.state.phase).toBe("recording");
  storedDraft = null;
  await screen.rerender(<Probe ownerKey="thread-b" persistentDraft={persistentDraft} />);
  await vi.waitFor(() => expect(mocks.voice.busyElsewhere).toBe(false));
  expect(mocks.transcribeCalls).toEqual([]);
  expect(persistentDraft.commitStoredText).not.toHaveBeenCalled();
});
