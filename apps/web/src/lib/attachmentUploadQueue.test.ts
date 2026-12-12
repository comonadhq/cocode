import { EnvironmentId } from "@cocode/contracts";
import { BearerConnectionTarget, RelayConnectionTarget } from "@cocode/client-runtime/connection";
import * as Option from "effect/Option";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { Atom, AsyncResult } from "effect/reactivity";
import { appAtomRegistry } from "../rpc/atomRegistry";

import {
  composerFileNeedsReattach,
  DraftId,
  useComposerDraftStore,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
} from "../composerDraftStore";

const mocks = vi.hoisted(() => ({
  connectionStateAtom: vi.fn(),
  createAssetUrl: vi.fn(),
  createUploadUrl: Symbol("create-upload-url"),
  executeAtomQuery: vi.fn(),
  removeUpload: Symbol("remove-upload"),
  runAtomCommand: vi.fn(),
  readEnvironmentScope: vi.fn(),
  readPreparedConnection: vi.fn(),
  preparedConnectionValueAtom: vi.fn(),
  initialConfigValueAtom: vi.fn(),
}));

vi.mock("@cocode/client-runtime/state/runtime", () => ({
  executeAtomQuery: mocks.executeAtomQuery,
  runAtomCommand: mocks.runAtomCommand,
  squashAtomCommandFailure: (result: { readonly error: unknown }) => result.error,
}));

vi.mock("../rpc/atomRegistry", async () => {
  const { AtomRegistry } = await import("effect/reactivity");
  return { appAtomRegistry: AtomRegistry.make() };
});

vi.mock("../connection/catalog", () => ({
  environmentCatalog: { stateAtom: mocks.connectionStateAtom },
}));

vi.mock("../state/assets", () => ({
  assetEnvironment: { createUrl: mocks.createAssetUrl },
}));

vi.mock("../state/attachments", () => ({
  attachmentEnvironment: {
    createUploadUrl: mocks.createUploadUrl,
    remove: mocks.removeUpload,
  },
}));

vi.mock("../state/session", () => ({
  environmentSession: {
    preparedConnectionValueAtom: mocks.preparedConnectionValueAtom,
    initialConfigValueAtom: mocks.initialConfigValueAtom,
  },
  readEnvironmentScope: mocks.readEnvironmentScope,
  readPreparedConnection: mocks.readPreparedConnection,
}));

import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  readAttachmentUpload,
  refreshExpiredAttachmentUploads,
  releaseAttachmentUpload,
  releaseDraftAttachments,
  retryAttachmentUpload,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "./attachmentUploadQueue";

type ProgressListener = (event: {
  readonly lengthComputable: boolean;
  readonly loaded: number;
  readonly total: number;
}) => void;

class TestXmlHttpRequest {
  static requests: TestXmlHttpRequest[] = [];

  status = 0;
  timeout = 0;
  method: string | null = null;
  url: string | null = null;
  readonly headers = new Map<string, string>();
  readonly listeners = new Map<string, () => void>();
  progressListener: ProgressListener | null = null;

  readonly upload = {
    addEventListener: (_event: string, listener: ProgressListener) => {
      this.progressListener = listener;
    },
  };

  constructor() {
    TestXmlHttpRequest.requests.push(this);
  }

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers.set(name, value);
  }

  addEventListener(event: string, listener: () => void): void {
    this.listeners.set(event, listener);
  }

  send(): void {}

  abort(): void {
    this.listeners.get("abort")?.();
  }

  progress(loaded: number, total: number): void {
    this.progressListener?.({ lengthComputable: true, loaded, total });
  }

  complete(status = 204): void {
    this.status = status;
    this.listeners.get("load")?.();
  }
}

const firstEnvironment = EnvironmentId.make("environment-1");
const secondEnvironment = EnvironmentId.make("environment-2");

function largeUpload(sizeBytes: number) {
  const image = makeFile("big");
  Object.defineProperty(image.file, "size", { value: sizeBytes });
  const base = { environmentId: firstEnvironment, label: "Desk" };
  const direct = {
    target: new BearerConnectionTarget({ ...base, connectionId: "direct" }),
    httpBaseUrl: "https://desk.tail1234.ts.net/",
  };
  const relay = {
    target: new RelayConnectionTarget(base),
    httpBaseUrl: "https://relay.test/",
  };
  const route = Atom.make(Option.some<typeof direct | typeof relay>(direct));
  const config = Atom.make({
    environment: { capabilities: { fileAttachments: { maxUploadBytes: 2 * 1024 ** 3 } } },
  });
  mocks.preparedConnectionValueAtom.mockReturnValue(route);
  mocks.initialConfigValueAtom.mockReturnValue(config);
  mocks.readPreparedConnection.mockReturnValue(direct);
  const switchToRelay = () => {
    mocks.readPreparedConnection.mockReturnValue(relay);
    appAtomRegistry.set(route, Option.some(relay));
  };
  return {
    input: { environmentId: firstEnvironment, image: { ...image, sizeBytes } },
    config,
    switchToRelay,
  };
}

function makeImage(id: string): ComposerImageAttachment {
  const file = new File([new Uint8Array([1, 2, 3])], `${id}.png`, { type: "image/png" });
  return {
    type: "image",
    id,
    name: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    previewUrl: `blob:${id}`,
    file,
  };
}

function makeFile(id: string): ComposerFileAttachment {
  const file = new File([new Uint8Array([1, 2, 3])], `${id}.pdf`, {
    type: "application/pdf",
  });
  return {
    type: "file",
    id,
    name: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    file,
  };
}

const connectionStates = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make(AsyncResult.success({ phase: "connected" })),
);

function setConnected(environmentId: EnvironmentId, connected: boolean) {
  appAtomRegistry.set(
    connectionStates(environmentId),
    AsyncResult.success({ phase: connected ? "connected" : "backoff" }),
  );
}

describe("attachmentUploadQueue", () => {
  beforeEach(() => {
    mocks.connectionStateAtom.mockImplementation(connectionStates);
    setConnected(firstEnvironment, true);
    setConnected(secondEnvironment, true);
    TestXmlHttpRequest.requests = [];
    mocks.createAssetUrl.mockReset();
    mocks.createAssetUrl.mockImplementation((target: unknown) => target);
    mocks.executeAtomQuery.mockReset();
    mocks.executeAtomQuery.mockResolvedValue({ _tag: "Success", value: {} });
    mocks.runAtomCommand.mockReset();
    mocks.readEnvironmentScope.mockReset().mockReturnValue(true);
    mocks.readPreparedConnection.mockReset();
    mocks.readPreparedConnection.mockReturnValue({ httpBaseUrl: "https://environment.test/" });
    mocks.runAtomCommand.mockImplementation(
      async (
        _registry: unknown,
        command: unknown,
        target: {
          readonly environmentId: EnvironmentId;
          readonly input: { readonly name?: string };
        },
      ) => {
        if (command === mocks.createUploadUrl) {
          const attachmentId = `pending-${target.environmentId}-${target.input.name}`;
          return {
            _tag: "Success",
            value: {
              attachmentId,
              relativeUrl: `/api/attachments/upload/${attachmentId}`,
              expiresAt: 1,
            },
          };
        }
        return { _tag: "Success", value: undefined };
      },
    );
    vi.stubGlobal("XMLHttpRequest", TestXmlHttpRequest);
  });

  afterEach(() => {
    for (const imageId of Object.keys(useAttachmentUploadStore.getState().uploadsByImageId)) {
      releaseAttachmentUpload(imageId);
    }
    vi.unstubAllGlobals();
  });

  it.each([52_428_800, 52_428_801])(
    "honors an older server's 50 MiB limit for a %i byte retry",
    async (size) => {
      const { input, config } = largeUpload(size);
      appAtomRegistry.set(config, {
        environment: { capabilities: { fileAttachments: { maxUploadBytes: 52_428_800 } } },
      });
      using _send = vi.spyOn(TestXmlHttpRequest.prototype, "send").mockImplementation(function (
        this: TestXmlHttpRequest,
      ) {
        this.complete();
      });
      retryAttachmentUpload(input);
      await awaitAttachmentUploads([input.image.id]);
      expect(TestXmlHttpRequest.requests).toHaveLength(size === 52_428_800 ? 1 : 0);
      expect(mocks.runAtomCommand).toHaveBeenCalledTimes(size === 52_428_800 ? 1 : 0);
    },
  );

  it("extends the request deadline only while a large file makes progress", async () => {
    const { input } = largeUpload(52_428_801);
    using time = vi.spyOn(performance, "now").mockReturnValue(1_000);
    using _send = vi.spyOn(TestXmlHttpRequest.prototype, "send").mockImplementation(function (
      this: TestXmlHttpRequest,
    ) {
      time.mockReturnValue(301_000);
      this.progress(12_000, 52_428_801);
      this.complete();
    });
    startAttachmentUpload(input);
    await awaitAttachmentUploads([input.image.id]);
    expect(TestXmlHttpRequest.requests.map((request) => request.timeout)).toEqual([600_000]);
    expect(
      getUploadedAttachments({ environmentId: firstEnvironment, images: [input.image] }),
    ).toEqual([
      {
        type: "file",
        id: "pending-environment-1-big.pdf",
        name: "big.pdf",
        sizeBytes: 52_428_801,
        mimeType: "application/pdf",
      },
    ]);
  });

  it("does not send a large file to the relay if the route changes while minting", async () => {
    const { input, switchToRelay } = largeUpload(52_428_801);
    const mint = Promise.withResolvers<unknown>();
    const started = Promise.withResolvers<void>();
    mocks.runAtomCommand.mockImplementationOnce(() => {
      started.resolve();
      return mint.promise;
    });
    using _send = vi.spyOn(TestXmlHttpRequest.prototype, "send").mockImplementation(function (
      this: TestXmlHttpRequest,
    ) {
      this.complete();
    });
    startAttachmentUpload(input);
    await started.promise;
    switchToRelay();
    mint.resolve({
      _tag: "Success",
      value: {
        attachmentId: "pending-big",
        relativeUrl: "/api/attachments/upload/pending-big",
        expiresAt: 1,
      },
    });
    await awaitAttachmentUploads([input.image.id]);
    expect(TestXmlHttpRequest.requests).toHaveLength(0);
    expect(
      mocks.runAtomCommand.mock.calls
        .filter((call) => call[1] === mocks.removeUpload)
        .map((call) => call[2]),
    ).toEqual([{ environmentId: firstEnvironment, input: { attachmentId: "pending-big" } }]);
  });

  it("[control:sync-upload-route] stops an in-flight large upload and cleans up once when the connection switches to relay", async () => {
    const { input, switchToRelay } = largeUpload(2_147_483_648);
    const started = Promise.withResolvers<void>();
    using _send = vi
      .spyOn(TestXmlHttpRequest.prototype, "send")
      .mockImplementation(() => started.resolve());
    using abort = vi.spyOn(TestXmlHttpRequest.prototype, "abort");
    startAttachmentUpload(input);
    await started.promise;
    expect(TestXmlHttpRequest.requests.map((request) => request.url)).toEqual([
      "https://desk.tail1234.ts.net/api/attachments/upload/pending-environment-1-big.pdf",
    ]);
    switchToRelay();
    expect(abort).toHaveBeenCalledOnce();
    await awaitAttachmentUploads([input.image.id]);
    expect(readAttachmentUpload(input.image.id)).toBeUndefined();
    expect(
      mocks.runAtomCommand.mock.calls
        .filter((call) => call[1] === mocks.removeUpload)
        .map((call) => call[2]),
    ).toEqual([
      { environmentId: firstEnvironment, input: { attachmentId: "pending-environment-1-big.pdf" } },
    ]);
  });

  it("[control:compat-upload-expiry] refreshes one expired upload across sends", async () => {
    const images = [makeImage("expired-ready"), makeImage("valid-ready")];
    useAttachmentUploadStore.setState({
      uploadsByImageId: Object.fromEntries(
        images.map(({ id }) => [
          id,
          { status: "ready", environmentId: firstEnvironment, attachmentId: id },
        ]),
      ),
    });
    mocks.executeAtomQuery.mockImplementation(
      async (_registry, target: { input: { resource: { attachmentId: string } } }) =>
        target.input.resource.attachmentId === "expired-ready"
          ? { _tag: "Failure", error: { _tag: "AssetAttachmentNotFoundError" } }
          : { _tag: "Success", value: {} },
    );
    using transfer = vi.spyOn(TestXmlHttpRequest.prototype, "send").mockImplementation(function (
      this: TestXmlHttpRequest,
    ) {
      this.complete();
    });
    await Promise.all(
      [1, 2].map(() =>
        refreshExpiredAttachmentUploads({ environmentId: firstEnvironment, images }),
      ),
    );
    expect(
      getUploadedAttachments({ environmentId: firstEnvironment, images })?.map(({ id }) => id),
    ).toEqual(["pending-environment-1-expired-ready.png", "valid-ready"]);
    expect(transfer).toHaveBeenCalledOnce();
  });

  it("retains a ready upload when the environment cannot confirm its existence", async () => {
    const image = makeImage("read-failure");
    const uploadsByImageId = {
      [image.id]: {
        status: "ready" as const,
        environmentId: firstEnvironment,
        attachmentId: "pending-kept",
      },
    };
    useAttachmentUploadStore.setState({ uploadsByImageId });
    mocks.executeAtomQuery.mockRejectedValueOnce(new Error("Connection interrupted"));
    await expect(
      refreshExpiredAttachmentUploads({ environmentId: firstEnvironment, images: [image] }),
    ).rejects.toThrow("Uploaded attachment could not be verified.");
    expect(readAttachmentUpload(image.id)).toBe(uploadsByImageId[image.id]);
    expect(mocks.runAtomCommand).not.toHaveBeenCalled();
    expect(TestXmlHttpRequest.requests).toHaveLength(0);
  });

  it("does not restart a removed attachment when verification finishes", async () => {
    const image = makeImage("removed-while-checking");
    useAttachmentUploadStore.setState({
      uploadsByImageId: {
        [image.id]: {
          status: "ready",
          environmentId: firstEnvironment,
          attachmentId: "pending-old",
        },
      },
    });
    const verification = Promise.withResolvers<{
      readonly _tag: "Failure";
      readonly error: { readonly _tag: "AssetAttachmentNotFoundError" };
    }>();
    mocks.executeAtomQuery.mockReturnValueOnce(verification.promise);
    const refresh = refreshExpiredAttachmentUploads({
      environmentId: firstEnvironment,
      images: [image],
    });
    releaseAttachmentUpload(image.id);
    verification.resolve({ _tag: "Failure", error: { _tag: "AssetAttachmentNotFoundError" } });
    await refresh;
    expect(readAttachmentUpload(image.id)).toBeUndefined();
    expect(TestXmlHttpRequest.requests).toHaveLength(0);
  });

  it("uploads images immediately and sends attachment references", async () => {
    const image = {
      ...makeImage("image-1"),
      source: {
        kind: "snap-shot" as const,
        capturedAt: "2026-08-24T11:00:00.000Z",
        appName: "Terminal",
        windowTitle: "Tests",
      },
    };
    startAttachmentUpload({ environmentId: firstEnvironment, image });
    await Promise.resolve();

    const request = TestXmlHttpRequest.requests[0]!;
    expect(request.method).toBe("POST");
    expect(request.url).toBe(
      "https://environment.test/api/attachments/upload/pending-environment-1-image-1.png",
    );
    request.progress(1, 3);
    expect(readAttachmentUpload(image.id)).toMatchObject({ status: "uploading", progress: 1 / 3 });

    const settled = awaitAttachmentUploads([image.id]);
    request.complete();
    await settled;

    expect(getUploadedAttachments({ environmentId: firstEnvironment, images: [image] })).toEqual([
      {
        type: "image",
        id: "pending-environment-1-image-1.png",
        name: "image-1.png",
        mimeType: "image/png",
        sizeBytes: 3,
        source: {
          kind: "snap-shot",
          capturedAt: "2026-08-24T11:00:00.000Z",
          appName: "Terminal",
          windowTitle: "Tests",
        },
      },
    ]);

    releaseDraftAttachments([image]);
    expect(readAttachmentUpload(image.id)).toBeUndefined();
    expect(mocks.runAtomCommand).toHaveBeenCalledWith(
      expect.anything(),
      mocks.removeUpload,
      {
        environmentId: firstEnvironment,
        input: { attachmentId: "pending-environment-1-image-1.png" },
      },
      expect.anything(),
    );
  });

  it("persists a background completion's ids to the draft with no composer mounted", async () => {
    const draftId = DraftId.make("draft-background-upload");
    const file = makeFile("background");
    const draftStore = useComposerDraftStore.getState();
    draftStore.addFiles(draftId, [file]);
    try {
      startAttachmentUpload({
        environmentId: firstEnvironment,
        image: file,
        draftTarget: draftId,
      });
      await Promise.resolve();

      const settled = awaitAttachmentUploads([file.id]);
      TestXmlHttpRequest.requests[0]!.complete();
      await settled;

      expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.files).toMatchObject([
        {
          id: file.id,
          uploadedAttachmentId: "pending-environment-1-background.pdf",
          uploadEnvironmentId: firstEnvironment,
        },
      ]);
    } finally {
      useComposerDraftStore.getState().clearComposerContent(draftId);
    }
  });

  it("turns an expired persisted file into a marker that a re-pick can replace", async () => {
    const draftId = DraftId.make("draft-expired-upload");
    const file: ComposerFileAttachment = {
      ...makeFile("expired"),
      file: null,
      uploadedAttachmentId: "pending-expired-pdf",
      uploadEnvironmentId: firstEnvironment,
    };
    mocks.executeAtomQuery.mockResolvedValueOnce({
      _tag: "Failure",
      error: { _tag: "AssetAttachmentNotFoundError" },
    });
    useComposerDraftStore.getState().addFiles(draftId, [file]);

    try {
      startAttachmentUpload({
        environmentId: firstEnvironment,
        image: file,
        draftTarget: draftId,
      });
      await awaitAttachmentUploads([file.id]);

      const marker = useComposerDraftStore.getState().getComposerDraft(draftId)?.files[0];
      expect(readAttachmentUpload(file.id)).toBeUndefined();
      expect(marker?.uploadedAttachmentId).toBeUndefined();
      expect(marker?.uploadEnvironmentId).toBeUndefined();
      expect(marker && composerFileNeedsReattach(marker)).toBe(true);

      const replacementBytes = new File([new Uint8Array([1, 2, 3])], file.name, {
        type: file.mimeType,
      });
      const replacement: ComposerFileAttachment = {
        type: "file",
        id: "expired-repicked",
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        file: replacementBytes,
      };
      useComposerDraftStore.getState().addFiles(draftId, [replacement]);
      expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.files).toMatchObject([
        { id: replacement.id, file: replacementBytes },
      ]);

      startAttachmentUpload({
        environmentId: firstEnvironment,
        image: replacement,
        draftTarget: draftId,
      });
      await Promise.resolve();
      const settled = awaitAttachmentUploads([replacement.id]);
      TestXmlHttpRequest.requests[0]!.complete();
      await settled;

      expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.files).toMatchObject([
        {
          id: replacement.id,
          uploadedAttachmentId: "pending-environment-1-expired.pdf",
          uploadEnvironmentId: firstEnvironment,
        },
      ]);
      const removeCalls = mocks.runAtomCommand.mock.calls.filter(
        ([, command]) => command === mocks.removeUpload,
      );
      expect(removeCalls).toEqual([]);
    } finally {
      useComposerDraftStore.getState().clearComposerContent(draftId);
    }
  });

  it("keeps the persisted upload when retrying after a transient verification failure", async () => {
    const draftId = DraftId.make("draft-transient-verification");
    const file: ComposerFileAttachment = {
      ...makeFile("flaky"),
      file: null,
      uploadedAttachmentId: "pending-flaky-pdf",
      uploadEnvironmentId: firstEnvironment,
    };
    mocks.executeAtomQuery.mockResolvedValueOnce({
      _tag: "Failure",
      error: new Error("socket closed"),
    });
    useComposerDraftStore.getState().addFiles(draftId, [file]);

    try {
      startAttachmentUpload({
        environmentId: firstEnvironment,
        image: file,
        draftTarget: draftId,
      });
      await awaitAttachmentUploads([file.id]);
      expect(readAttachmentUpload(file.id)).toMatchObject({
        status: "failed",
        reason: "Uploaded file could not be verified. Retry when the server reconnects.",
      });
      expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.files).toMatchObject([
        {
          uploadedAttachmentId: "pending-flaky-pdf",
          uploadEnvironmentId: firstEnvironment,
        },
      ]);

      retryAttachmentUpload({
        environmentId: firstEnvironment,
        image: file,
        draftTarget: draftId,
      });
      await awaitAttachmentUploads([file.id]);

      expect(readAttachmentUpload(file.id)).toEqual({
        status: "ready",
        environmentId: firstEnvironment,
        attachmentId: "pending-flaky-pdf",
      });
      expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.files).toMatchObject([
        {
          uploadedAttachmentId: "pending-flaky-pdf",
          uploadEnvironmentId: firstEnvironment,
        },
      ]);
      const removeCalls = mocks.runAtomCommand.mock.calls.filter(
        ([, command]) => command === mocks.removeUpload,
      );
      expect(removeCalls).toEqual([]);
    } finally {
      useComposerDraftStore.getState().clearComposerContent(draftId);
    }
  });

  it("does not let stalled uploads block another environment", async () => {
    const images = ["image-a", "image-b", "image-c", "image-d"].map(makeImage);
    for (const image of images) {
      startAttachmentUpload({ environmentId: firstEnvironment, image });
    }
    const otherEnvironmentImage = makeImage("image-other");
    startAttachmentUpload({ environmentId: secondEnvironment, image: otherEnvironmentImage });
    await Promise.resolve();

    expect(TestXmlHttpRequest.requests).toHaveLength(4);
    const otherRequest = TestXmlHttpRequest.requests.find((request) =>
      request.url?.includes("environment-2"),
    );
    expect(otherRequest).toBeDefined();

    for (const request of TestXmlHttpRequest.requests) {
      request.complete();
    }
    await Promise.all([
      ...images.slice(0, 3).map((image) => awaitAttachmentUploads([image.id])),
      awaitAttachmentUploads([otherEnvironmentImage.id]),
    ]);
    await Promise.resolve();
    TestXmlHttpRequest.requests[4]!.complete();
    await awaitAttachmentUploads([images[3]!.id]);
  });
});
