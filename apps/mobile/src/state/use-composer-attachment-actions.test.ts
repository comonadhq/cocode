import { DEFAULT_SERVER_SETTINGS, EnvironmentId, type ServerConfig } from "@cocode/contracts";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";
import { useComposerAttachmentActions } from "./use-composer-attachment-actions";

const state = vi.hoisted(() => ({
  attachments: Array<{ name: string }>(),
  write: vi.fn<(name: string) => Promise<{ name: string }>>(),
}));
vi.mock("../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../lib/composerImages", () => ({
  createPastedTextComposerAttachment: ({ name }: { name: string }) => state.write(name),
}));
vi.mock("./use-composer-drafts", () => ({
  getComposerDraftSnapshot: () => ({ attachments: state.attachments }),
  appendComposerDraftAttachments: (_key: string, attachments: { name: string }[]) => {
    state.attachments.push(...attachments);
    return 0;
  },
}));

const serverConfig: ServerConfig = {
  environment: {
    environmentId: EnvironmentId.make("local"),
    label: "Local",
    platform: { os: "darwin", arch: "arm64" },
    serverVersion: "0.0.0-test",
    capabilities: { repositoryIdentity: true, fileAttachments: { maxUploadBytes: 1024 } },
  },
  auth: {
    policy: "loopback-browser",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["browser-session-cookie", "bearer-access-token"],
    sessionCookieName: "cocode_session",
  },
  cwd: "/workspace",
  keybindingsConfigPath: "/workspace/keybindings.json",
  keybindings: [],
  issues: [],
  providers: [],
  availableEditors: [],
  observability: {
    logsDirectoryPath: "/workspace/logs",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
    otlpLogsEnabled: false,
  },
  settings: DEFAULT_SERVER_SETTINGS,
};

it("[control:sync-fix-53533-mobile] [control:sync-fix-53878-mobile] reserves pending file names and reuses them when the draft no longer holds them", async () => {
  state.attachments.length = 0;
  const pending = Promise.withResolvers<void>();
  state.write
    .mockReset()
    .mockImplementationOnce(async (name) => {
      await pending.promise;
      return { name };
    })
    .mockImplementation(async (name) => ({ name }));
  let actions: ReturnType<typeof useComposerAttachmentActions> | undefined;
  function Composer({ existingAttachmentNames }: { existingAttachmentNames: string[] }) {
    actions = useComposerAttachmentActions({
      draftKey: "draft",
      serverConfig,
      existingAttachmentNames,
    });
    return null;
  }
  renderToString(createElement(Composer, { existingAttachmentNames: [] }));
  const paste = () =>
    requirePresent(actions).onNativePasteText({
      value: "",
      eventCount: 1,
      text: "text",
      selection: { start: 0, end: 0 },
    });
  const first = paste();
  await paste();
  expect(state.attachments).toEqual([{ name: "pasted-text-2.txt" }]);
  pending.resolve();
  await first;
  await paste();
  expect(state.attachments.map(({ name }) => name)).toEqual([
    "pasted-text-2.txt",
    "pasted-text.txt",
    "pasted-text-3.txt",
  ]);
  state.attachments.length = 0;
  await paste();
  expect(state.attachments).toEqual([{ name: "pasted-text.txt" }]);
  state.attachments.length = 0;
  renderToString(createElement(Composer, { existingAttachmentNames: ["pasted-text.txt"] }));
  await paste();
  expect(state.attachments).toEqual([{ name: "pasted-text-2.txt" }]);
});
